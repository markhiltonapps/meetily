//! "Summarize my week": one recap of every meeting in a date range, written
//! by the summary model the person configured.
//!
//! Each meeting contributes its saved summary, or the start of its
//! transcript when it has no summary yet. Nothing is stored.

use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::SqlitePool;
use tauri::{AppHandle, Runtime};

use crate::state::AppState;

const SYSTEM_PROMPT: &str = "You write a short recap of a person's meetings over a period, for that person. \
You are given notes for each meeting inside <meeting> tags, with its title and date. Use only facts from those notes; \
never invent names, numbers, dates or decisions. Write in Markdown with these sections, leaving out any \
section that would be empty:\n\
## Highlights\n3 to 6 bullets on what mattered most across all the meetings.\n\
## Decisions\nBullets, each ending with the meeting title in parentheses.\n\
## Action items\nBullets with the owner first when known, e.g. \"**Sam** — send the deck (Acme call)\".\n\
## Open questions\nThings left unresolved.\n\
## Meeting by meeting\nOne bullet per meeting: **Title** (date) — one sentence.\n\
Be brief and concrete. No preamble and no closing remarks.";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecapMeeting {
    pub id: String,
    pub title: String,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecapResponse {
    /// Empty when there were no meetings in the range.
    pub markdown: String,
    pub meetings: Vec<RecapMeeting>,
}

fn parse_time(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value).ok().map(|d| d.with_timezone(&Utc))
}

/// Meetings whose start falls in [start, end), oldest first.
pub fn meetings_in_range(rows: Vec<(String, String, String)>, start: DateTime<Utc>, end: DateTime<Utc>) -> Vec<RecapMeeting> {
    let mut found: Vec<(DateTime<Utc>, RecapMeeting)> = rows
        .into_iter()
        .filter_map(|(id, title, created_at)| {
            let at = parse_time(&created_at)?;
            (at >= start && at < end).then(|| (at, RecapMeeting { id, title, created_at }))
        })
        .collect();
    found.sort_by_key(|(at, _)| *at);
    found.into_iter().map(|(_, m)| m).collect()
}

/// Cut text to at most `max` bytes on a character boundary, marking the cut.
fn clip(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", text[..end].trim_end())
}

fn format_day(created_at: &str) -> String {
    parse_time(created_at)
        .map(|d| d.with_timezone(&chrono::Local).format("%a %b %-d").to_string())
        .unwrap_or_default()
}

/// The prompt body: each meeting's notes, sharing the model's text budget.
pub fn build_prompt(period_label: &str, notes: &[(RecapMeeting, String)], budget: usize) -> String {
    let per_meeting = (budget / notes.len().max(1)).max(600);
    let mut prompt = format!("Recap of my meetings: {}.\n\n", period_label);
    for (meeting, text) in notes {
        prompt.push_str(&format!(
            "<meeting title=\"{}\" date=\"{}\">\n{}\n</meeting>\n\n",
            meeting.title.replace('"', "'"),
            format_day(&meeting.created_at),
            clip(text.trim(), per_meeting)
        ));
    }
    prompt
}

async fn meeting_notes(pool: &SqlitePool, meeting: &RecapMeeting) -> Result<String, sqlx::Error> {
    let summary: Option<(Option<String>,)> =
        sqlx::query_as("SELECT result FROM summary_processes WHERE meeting_id = ? AND status = 'completed'")
            .bind(&meeting.id)
            .fetch_optional(pool)
            .await?;
    let markdown = summary
        .and_then(|(result,)| result)
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|json| json.get("markdown").and_then(|m| m.as_str()).map(str::to_string))
        .filter(|m| !m.trim().is_empty());
    if let Some(markdown) = markdown {
        return Ok(markdown);
    }

    // No summary yet: use the transcript instead.
    let lines: Vec<(String,)> = sqlx::query_as(
        "SELECT transcript FROM transcripts WHERE meeting_id = ?
         ORDER BY COALESCE(audio_start_time, 0), timestamp",
    )
    .bind(&meeting.id)
    .fetch_all(pool)
    .await?;
    let transcript = lines.into_iter().map(|(t,)| t).collect::<Vec<_>>().join(" ");
    Ok(if transcript.trim().is_empty() {
        "(No notes or transcript for this meeting.)".to_string()
    } else {
        format!("Transcript excerpt: {}", transcript)
    })
}

/// Recap every meeting that started in [start, end).
#[tauri::command]
pub async fn summarize_period<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    start: String,
    end: String,
    label: String,
) -> Result<RecapResponse, String> {
    let start = parse_time(&start).ok_or("That start date isn't valid")?;
    let end = parse_time(&end).ok_or("That end date isn't valid")?;
    let pool = state.db_manager.pool().clone();

    let rows: Vec<(String, String, String)> = sqlx::query_as("SELECT id, title, created_at FROM meetings")
        .fetch_all(&pool)
        .await
        .map_err(|e| format!("Could not read your meetings: {}", e))?;
    let meetings = meetings_in_range(rows, start, end);
    if meetings.is_empty() {
        return Ok(RecapResponse { markdown: String::new(), meetings });
    }

    let mut notes = Vec::with_capacity(meetings.len());
    for meeting in &meetings {
        let text = meeting_notes(&pool, meeting)
            .await
            .map_err(|e| format!("Could not read your meeting notes: {}", e))?;
        notes.push((meeting.clone(), text));
    }

    let provider = crate::ask::configured_provider(&pool).await?;
    let prompt = build_prompt(&label, &notes, crate::ask::context_budget(&provider));
    let markdown = crate::ask::complete_with_configured_model(&app, &pool, SYSTEM_PROMPT, &prompt).await?;
    Ok(RecapResponse { markdown: markdown.trim().to_string(), meetings })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, at: &str) -> (String, String, String) {
        (id.to_string(), format!("Meeting {}", id), at.to_string())
    }

    #[test]
    fn picks_meetings_in_range_oldest_first() {
        let rows = vec![
            row("late", "2026-12-19T13:00:00+00:00"),
            row("before", "2026-12-13T23:59:59+00:00"),
            row("early", "2026-12-14T00:00:00+00:00"),
            row("after", "2026-12-21T00:00:00+00:00"),
            row("bad", "not a date"),
        ];
        let start = parse_time("2026-12-14T00:00:00Z").unwrap();
        let end = parse_time("2026-12-21T00:00:00Z").unwrap();
        let ids: Vec<String> = meetings_in_range(rows, start, end).into_iter().map(|m| m.id).collect();
        assert_eq!(ids, vec!["early", "late"]);
    }

    #[test]
    fn prompt_shares_the_budget_between_meetings() {
        let meeting = |id: &str| RecapMeeting {
            id: id.into(),
            title: format!("Call {}", id),
            created_at: "2026-12-14T10:00:00+00:00".into(),
        };
        let long = "word ".repeat(2000);
        let prompt = build_prompt("this week", &[(meeting("a"), long.clone()), (meeting("b"), long)], 2000);
        assert!(prompt.starts_with("Recap of my meetings: this week."));
        assert!(prompt.contains("<meeting title=\"Call a\""));
        assert!(prompt.contains("<meeting title=\"Call b\""));
        // Two meetings, 1000 bytes each plus headings.
        assert!(prompt.len() < 2300, "prompt was {} bytes", prompt.len());
    }

    #[test]
    fn clip_respects_character_boundaries() {
        assert_eq!(clip("héllo wörld", 2), "h…");
        assert_eq!(clip("short", 10), "short");
    }
}
