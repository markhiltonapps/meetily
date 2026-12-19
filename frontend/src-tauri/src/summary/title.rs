//! Meeting titles: tell automatic names apart from ones people chose, and
//! ask the AI model for a short descriptive title.

use crate::database::repositories::meeting::MeetingsRepository;
use log::{info, warn};
use serde::Serialize;
use sqlx::SqlitePool;
use tauri::{AppHandle, Emitter, Runtime};

/// Event sent to the UI when the app renames a meeting on its own.
pub const TITLE_UPDATED_EVENT: &str = "meeting-title-updated";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleUpdatedPayload {
    pub meeting_id: String,
    pub title: String,
}

/// True for names the app made up, which are safe to replace:
/// `Meeting 18_12_26_16_13_47` (new recordings), blanks and placeholders.
/// Anything else was typed or chosen by a person and is left alone.
pub fn is_auto_title(title: &str) -> bool {
    let t = title.trim();
    if t.is_empty() {
        return true;
    }
    let lower = t.to_lowercase();
    if matches!(lower.as_str(), "+ new call" | "new call" | "untitled" | "untitled meeting" | "new meeting") {
        return true;
    }
    // "Meeting " followed by six two-digit groups joined by underscores.
    if let Some(rest) = t.strip_prefix("Meeting ") {
        let parts: Vec<&str> = rest.split('_').collect();
        return parts.len() == 6 && parts.iter().all(|p| p.len() == 2 && p.chars().all(|c| c.is_ascii_digit()));
    }
    false
}

/// Turn a model's reply (or a summary heading) into a usable title, or
/// `None` if it is a placeholder, generic, or the wrong length.
pub fn clean_title(candidate: &str) -> Option<String> {
    let line = candidate.lines().map(str::trim).find(|l| !l.is_empty())?;
    let mut t = line.trim_start_matches('#').trim().to_string();
    for prefix in ["Title:", "title:", "Meeting title:", "Meeting Title:"] {
        if let Some(rest) = t.strip_prefix(prefix) {
            t = rest.trim().to_string();
        }
    }
    let t = t
        .trim_matches(|c: char| matches!(c, '*' | '_' | '"' | '\'' | '`' | '“' | '”' | '‘' | '’'))
        .trim()
        .trim_end_matches('.')
        .trim()
        .to_string();

    let lower = t.to_lowercase();
    let placeholder = t.contains('<')
        || t.contains('[')
        || lower.contains("add title")
        || lower.contains("ai-generated")
        || lower.contains("generated title");
    let generic = matches!(
        lower.as_str(),
        "meeting" | "meeting summary" | "meeting notes" | "meeting report" | "summary" | "notes"
            | "title" | "untitled" | "meeting minutes" | "minutes" | "call summary" | "call notes"
    );
    let chars = t.chars().count();
    let words = t.split_whitespace().count();
    if placeholder || generic || is_auto_title(&t) || !(3..=80).contains(&chars) || words > 12 {
        return None;
    }
    Some(t)
}

const TITLE_SYSTEM_PROMPT: &str = "You write short, specific titles for meeting notes. \
Reply with the title only: 3 to 7 words, no quotes, no punctuation at the end, no dates. \
Name the main topic, and the company or project if one is clearly named.";

/// The best text to base a title on: the finished summary if there is one,
/// otherwise the start of the transcript.
async fn source_text(pool: &SqlitePool, meeting_id: &str) -> Result<String, String> {
    let summary: Option<(Option<String>,)> = sqlx::query_as(
        "SELECT result FROM summary_processes WHERE meeting_id = ? AND status = 'completed'",
    )
    .bind(meeting_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    if let Some((Some(result),)) = summary {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&result) {
            if let Some(markdown) = json.get("markdown").and_then(|m| m.as_str()) {
                if !markdown.trim().is_empty() {
                    return Ok(first_words(markdown, 900));
                }
            }
        }
    }
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT transcript FROM transcripts WHERE meeting_id = ?
         ORDER BY COALESCE(audio_start_time, 0), timestamp",
    )
    .bind(meeting_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let text = rows.into_iter().map(|(t,)| t).collect::<Vec<_>>().join(" ");
    if text.trim().is_empty() {
        return Err("This meeting has no transcript or summary to name it from yet.".to_string());
    }
    Ok(first_words(&text, 900))
}

fn first_words(text: &str, limit: usize) -> String {
    text.split_whitespace().take(limit).collect::<Vec<_>>().join(" ")
}

/// Ask the configured AI model for a title. Does not save it.
pub async fn suggest_title<R: Runtime>(app: &AppHandle<R>, pool: &SqlitePool, meeting_id: &str) -> Result<String, String> {
    let text = source_text(pool, meeting_id).await?;
    let prompt = format!("Meeting notes:\n\n{}\n\nTitle:", text);
    let reply = crate::ask::complete_with_configured_model(app, pool, TITLE_SYSTEM_PROMPT, &prompt).await?;
    clean_title(&reply).ok_or_else(|| "The AI model didn't come up with a usable title. Try again.".to_string())
}

/// After a summary finishes: give an automatically named meeting a real
/// title. Uses the summary's own heading when it is a good one, otherwise
/// asks the model. Never renames a meeting a person has named.
pub async fn auto_title_after_summary<R: Runtime>(
    app: &AppHandle<R>,
    pool: &SqlitePool,
    meeting_id: &str,
    summary_markdown: &str,
) {
    let current = match MeetingsRepository::get_meeting(pool, meeting_id).await {
        Ok(Some(meeting)) => meeting.title,
        Ok(None) => return,
        Err(e) => {
            warn!("Auto title: could not read meeting {}: {}", meeting_id, e);
            return;
        }
    };
    if !is_auto_title(&current) {
        return;
    }

    let heading = crate::summary::processor::extract_meeting_name_from_markdown(summary_markdown)
        .and_then(|h| clean_title(&h));
    let title = match heading {
        Some(title) => title,
        None => match suggest_title(app, pool, meeting_id).await {
            Ok(title) => title,
            Err(e) => {
                warn!("Auto title: no title suggested for {}: {}", meeting_id, e);
                return;
            }
        },
    };

    match MeetingsRepository::update_meeting_name(pool, meeting_id, &title).await {
        Ok(true) => {
            info!("Auto title: named meeting {}", meeting_id);
            let _ = app.emit(
                TITLE_UPDATED_EVENT,
                TitleUpdatedPayload { meeting_id: meeting_id.to_string(), title },
            );
        }
        Ok(false) => {}
        Err(e) => warn!("Auto title: could not save title for {}: {}", meeting_id, e),
    }
}

/// Suggest a title for a meeting (the "Suggest title" button). The UI shows
/// it for the person to accept or edit; nothing is saved here.
#[tauri::command]
pub async fn api_suggest_meeting_title<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, crate::state::AppState>,
    meeting_id: String,
) -> Result<String, String> {
    let pool = state.db_manager.pool().clone();
    suggest_title(&app, &pool, &meeting_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_automatic_names() {
        assert!(is_auto_title("Meeting 18_12_26_16_13_47"));
        assert!(is_auto_title(""));
        assert!(is_auto_title("+ New Call"));
        assert!(!is_auto_title("Weekly sync with Acme"));
        assert!(!is_auto_title("Meeting with Sam"));
        assert!(!is_auto_title("Meeting 18_12_26"));
    }

    #[test]
    fn cleans_model_replies() {
        assert_eq!(clean_title("# Q1 Pricing Review with Acme").as_deref(), Some("Q1 Pricing Review with Acme"));
        assert_eq!(clean_title("Title: \"Hiring plan for support team.\"").as_deref(), Some("Hiring plan for support team"));
        assert_eq!(clean_title("**Website relaunch kickoff**\n\nextra").as_deref(), Some("Website relaunch kickoff"));
    }

    #[test]
    fn rejects_placeholders_and_generic_titles() {
        assert_eq!(clean_title("# <Add Title here>"), None);
        assert_eq!(clean_title("# [AI-Generated Title]"), None);
        assert_eq!(clean_title("Meeting Summary"), None);
        assert_eq!(clean_title("Meeting 18_12_26_16_13_47"), None);
        assert_eq!(clean_title("ok"), None);
        assert_eq!(clean_title("one two three four five six seven eight nine ten eleven twelve thirteen"), None);
    }
}
