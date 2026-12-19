//! "Follow-up email in one click": the configured AI model turns a meeting
//! summary into a short recap email, which the person can copy or open in
//! their email app.

use log::{info, warn};
use serde::Serialize;
use tauri::{AppHandle, Runtime};

use crate::state::AppState;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpEmail {
    pub subject: String,
    pub body: String,
}

const SYSTEM_PROMPT: &str = "You write follow-up emails after meetings, on behalf of the user, to the people who attended. \
Use only facts from the meeting summary you are given; never invent names, numbers or dates. \
Write a short, warm, professional email: one line of thanks, the key decisions, the action items with owners and due dates when known, \
and the next meeting if one was mentioned. Use plain text with \"-\" bullets, no Markdown headings or bold. \
Write in the language of the summary. End with \"Best,\" on its own line and no name. \
Reply in exactly this format:\nSubject: <subject line>\n\n<email body>";

/// Split the model's reply into a subject line and a body.
fn parse_email(reply: &str, fallback_subject: &str) -> FollowUpEmail {
    let text = reply.trim();
    let mut subject = String::new();
    let mut body_lines: Vec<&str> = Vec::new();
    let mut found_subject = false;
    for line in text.lines() {
        let trimmed = line.trim().trim_start_matches(['*', '#', ' ']);
        if !found_subject {
            if let Some(rest) = trimmed
                .strip_prefix("Subject:")
                .or_else(|| trimmed.strip_prefix("subject:"))
                .or_else(|| trimmed.strip_prefix("SUBJECT:"))
            {
                subject = rest.trim().trim_matches('*').trim().to_string();
                found_subject = true;
                continue;
            }
        }
        body_lines.push(line);
    }
    // Plain-text email: drop Markdown emphasis the model may have added.
    let body = body_lines.join("\n").replace("**", "").replace("__", "");
    let body = body.trim().to_string();
    if subject.is_empty() {
        subject = fallback_subject.to_string();
    }
    FollowUpEmail { subject, body }
}

/// Draft a recap email from the summary as it is shown (including the
/// person's edits).
#[tauri::command]
pub async fn draft_follow_up_email<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    title: String,
    summary_markdown: String,
    meeting_date: Option<String>,
) -> Result<FollowUpEmail, String> {
    let summary = summary_markdown.trim();
    if summary.is_empty() {
        return Err("This meeting has no summary yet. Generate one first.".to_string());
    }
    // Keep the prompt a sensible size for on-device models.
    let summary: String = summary.chars().take(12_000).collect();
    let mut user_prompt = format!("Meeting: {}\n", title.trim());
    if let Some(date) = meeting_date.filter(|d| !d.trim().is_empty()) {
        user_prompt.push_str(&format!("Date: {}\n", date.trim()));
    }
    user_prompt.push_str(&format!("\nMeeting summary:\n{}", summary));

    let pool = state.db_manager.pool().clone();
    let reply = crate::ask::complete_with_configured_model(&app, &pool, SYSTEM_PROMPT, &user_prompt)
        .await
        .map_err(|e| {
            warn!("Follow-up email failed: {}", e);
            format!("The AI model couldn't write the email: {}", e)
        })?;
    let fallback_subject = format!("Follow-up: {}", title.trim());
    let email = parse_email(&reply, &fallback_subject);
    if email.body.is_empty() {
        return Err("The AI model returned an empty email. Try again.".to_string());
    }
    info!("Drafted a follow-up email ({} characters)", email.body.chars().count());
    Ok(email)
}

/// Longest mailto link that email apps reliably accept (Outlook and the
/// Windows shell cut off around 2,000 characters).
const MAX_MAILTO_LENGTH: usize = 1_900;

/// Percent-encode for a mailto link (RFC 6068): spaces as %20, line breaks
/// as %0D%0A.
fn mailto_encode(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\n', "\r\n");
    let mut out = String::with_capacity(normalized.len() * 3);
    for byte in normalized.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

/// Build the mailto link. When the body is too long for a link, only the
/// subject is filled in (`false`): the caller has the text on the clipboard.
fn mailto_link(subject: &str, body: &str) -> (String, bool) {
    let full = format!("mailto:?subject={}&body={}", mailto_encode(subject), mailto_encode(body));
    if full.len() <= MAX_MAILTO_LENGTH {
        return (full, true);
    }
    (format!("mailto:?subject={}", mailto_encode(subject)), false)
}

/// Open a new email in the person's email app. Returns false when the body
/// was too long to include, so the UI can say to paste it.
#[tauri::command]
pub async fn open_email_draft(subject: String, body: String) -> Result<bool, String> {
    let (link, complete) = mailto_link(&subject, &body);
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        let result = open::that_detached(&link);
        #[cfg(not(windows))]
        let result = open::that(&link);
        result.map_err(|e| format!("Couldn't open your email app: {e}"))
    })
    .await
    .map_err(|e| format!("Couldn't open your email app: {e}"))??;
    Ok(complete)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_subject_and_body() {
        let email = parse_email(
            "Subject: Recap: Q1 pricing\n\nHi all,\n\nThanks for the call.\n- **Sam** updates the page by Friday\n\nBest,",
            "Follow-up",
        );
        assert_eq!(email.subject, "Recap: Q1 pricing");
        assert!(email.body.starts_with("Hi all,"));
        assert!(email.body.contains("- Sam updates the page by Friday"));
    }

    #[test]
    fn falls_back_when_there_is_no_subject_line() {
        let email = parse_email("Hi all,\nThanks!", "Follow-up: Weekly sync");
        assert_eq!(email.subject, "Follow-up: Weekly sync");
        assert_eq!(email.body, "Hi all,\nThanks!");
        let email = parse_email("**Subject:** Next steps\nHello", "x");
        assert_eq!(email.subject, "Next steps");
        assert_eq!(email.body, "Hello");
    }

    #[test]
    fn mailto_links_are_encoded_and_bounded() {
        let (link, complete) = mailto_link("Q1 & pricing", "Line one\nLine two: 100%");
        assert!(complete);
        assert_eq!(link, "mailto:?subject=Q1%20%26%20pricing&body=Line%20one%0D%0ALine%20two%3A%20100%25");
        let (link, complete) = mailto_link("Recap", &"long text ".repeat(400));
        assert!(!complete);
        assert_eq!(link, "mailto:?subject=Recap");
    }
}
