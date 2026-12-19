//! Action items board: every action item from every meeting summary, in one
//! checklist.
//!
//! Items are read from the "Action items" / "Next steps" / "To-do" sections
//! of each summary, so editing a summary updates the board. Which items are
//! done is kept in `action_items.json` in the app data folder (no database
//! change), keyed by a stable id made from the meeting and the item text.

use std::collections::HashMap;
use std::path::PathBuf;

use log::warn;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use crate::state::AppState;

const DONE_FILE: &str = "action_items.json";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionItem {
    pub id: String,
    pub text: String,
    pub meeting_id: String,
    pub meeting_title: String,
    pub meeting_created_at: String,
    /// When it was ticked off (RFC 3339), if it was.
    pub done_at: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct DoneFile {
    #[serde(default)]
    done: HashMap<String, String>,
}

/// Section headings whose bullets are action items.
fn is_action_heading(heading: &str) -> bool {
    let h = heading.to_lowercase();
    [
        "action item", "action point", "next step", "to-do", "todo", "to do", "follow-up", "follow up",
        "followup", "tasks", "assignments", "deliverables", "owners",
    ]
    .iter()
    .any(|k| h.contains(k))
}

/// The heading text of a Markdown heading or a line that is only bold text
/// ("**Action items**", "**Next steps:**"); None for other lines.
fn heading_text(line: &str) -> Option<String> {
    let t = line.trim();
    if t.starts_with('#') {
        return Some(t.trim_start_matches('#').trim().trim_matches('*').trim().to_string());
    }
    let inner = t.strip_prefix("**").and_then(|r| r.strip_suffix("**").or_else(|| r.strip_suffix("**:")))?;
    if inner.is_empty() || inner.contains("**") {
        return None;
    }
    Some(inner.trim_end_matches(':').trim().to_string())
}

/// The text of a list item ("- x", "* x", "1. x", "- [ ] x"), or None.
fn list_item(line: &str) -> Option<(usize, String)> {
    let indent = line.len() - line.trim_start().len();
    let t = line.trim_start();
    let rest = if let Some(r) = t.strip_prefix("- ").or_else(|| t.strip_prefix("* ")).or_else(|| t.strip_prefix("+ ")).or_else(|| t.strip_prefix("• ")) {
        r
    } else {
        let digits = t.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits == 0 {
            return None;
        }
        t[digits..].strip_prefix(". ").or_else(|| t[digits..].strip_prefix(") "))?
    };
    let rest = rest
        .trim_start_matches("[ ] ")
        .trim_start_matches("[x] ")
        .trim_start_matches("[X] ");
    Some((indent, rest.to_string()))
}

/// Plain text for display: no bold/italic markers or stray spaces.
fn clean(text: &str) -> String {
    text.replace("**", "").replace("__", "").split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_placeholder(text: &str) -> bool {
    let t = text.to_lowercase();
    t.is_empty()
        || t == "none"
        || t == "n/a"
        || t.starts_with("none ")
        || t.starts_with("no action items")
        || t.starts_with("no next steps")
        || t.starts_with("not discussed")
        || t.starts_with("not mentioned")
}

/// Pull the action items out of a summary's Markdown.
pub fn extract_items(markdown: &str) -> Vec<String> {
    let mut items: Vec<String> = Vec::new();
    let mut in_section = false;
    let mut top_indent: Option<usize> = None;
    let mut table_header_seen = false;

    for line in markdown.lines() {
        if let Some(heading) = heading_text(line) {
            in_section = is_action_heading(&heading);
            top_indent = None;
            table_header_seen = false;
            continue;
        }
        if !in_section {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.starts_with('|') {
            // Table: skip the header row and the |---| separator.
            let cells: Vec<String> = trimmed
                .trim_matches('|')
                .split('|')
                .map(|c| clean(c.trim()))
                .collect();
            if cells.iter().all(|c| c.chars().all(|ch| ch == '-' || ch == ':' || ch == ' ')) {
                continue;
            }
            if !table_header_seen {
                table_header_seen = true;
                continue;
            }
            let text = cells.into_iter().filter(|c| !c.is_empty() && c != "-").collect::<Vec<_>>().join(" — ");
            if !is_placeholder(&text) {
                items.push(text);
            }
            continue;
        }
        if let Some((indent, text)) = list_item(line) {
            let text = clean(&text);
            if is_placeholder(&text) {
                continue;
            }
            let top = *top_indent.get_or_insert(indent);
            if indent > top {
                // A detail of the item above ("Owner: Sam"): keep it with it.
                if let Some(last) = items.last_mut() {
                    last.push_str(" — ");
                    last.push_str(&text);
                    continue;
                }
            }
            items.push(text);
        }
    }
    items
}

/// Stable id for an item: FNV-1a over the meeting id and normalized text.
pub fn item_id(meeting_id: &str, text: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    let normalized = text.to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ");
    for byte in meeting_id.bytes().chain([b'\n']).chain(normalized.bytes()) {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{:016x}", hash)
}

fn done_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join(DONE_FILE))
}

fn load_done<R: Runtime>(app: &AppHandle<R>) -> DoneFile {
    done_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save_done<R: Runtime>(app: &AppHandle<R>, done: &DoneFile) -> Result<(), String> {
    let path = done_path(app).ok_or("Could not find the app data folder")?;
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let text = serde_json::to_string_pretty(done).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("Could not save your checklist: {}", e))
}

/// All action items from all summaries, newest meeting first.
#[tauri::command]
pub async fn list_action_items<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ActionItem>, String> {
    let pool = state.db_manager.pool();
    let rows: Vec<(String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT m.id, m.title, m.created_at, s.result
         FROM meetings m JOIN summary_processes s ON s.meeting_id = m.id
         WHERE s.status = 'completed'
         ORDER BY m.created_at DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Could not read your meetings: {}", e))?;

    let done = load_done(&app).done;
    let mut items = Vec::new();
    for (meeting_id, title, created_at, result) in rows {
        let markdown = result
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
            .and_then(|json| json.get("markdown").and_then(|m| m.as_str()).map(str::to_string));
        let Some(markdown) = markdown else { continue };
        let mut seen = std::collections::HashSet::new();
        for text in extract_items(&markdown) {
            let id = item_id(&meeting_id, &text);
            if !seen.insert(id.clone()) {
                continue;
            }
            items.push(ActionItem {
                done_at: done.get(&id).cloned(),
                id,
                text,
                meeting_id: meeting_id.clone(),
                meeting_title: title.clone(),
                meeting_created_at: created_at.clone(),
            });
        }
    }
    Ok(items)
}

/// Tick an item off, or back on.
#[tauri::command]
pub async fn set_action_item_done<R: Runtime>(app: AppHandle<R>, id: String, done: bool) -> Result<Option<String>, String> {
    let mut file = load_done(&app);
    let result = if done {
        let at = chrono::Utc::now().to_rfc3339();
        file.done.insert(id, at.clone());
        Some(at)
    } else {
        file.done.remove(&id);
        None
    };
    save_done(&app, &file).map_err(|e| {
        warn!("Could not save action items: {}", e);
        e
    })?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_items_under_action_headings_only() {
        let md = "# Acme call\n\n**Summary**\n\n- We met about pricing\n\n**Action Items**\n\n- Sam updates the **pricing page** by Friday\n- [ ] Lee sends the contract\n  - Owner: Lee\n\n## Decisions\n\n- $49 per seat\n\n### Next steps:\n1. Book a follow-up call\n2) Share the deck\n";
        assert_eq!(
            extract_items(md),
            vec![
                "Sam updates the pricing page by Friday",
                "Lee sends the contract — Owner: Lee",
                "Book a follow-up call",
                "Share the deck",
            ]
        );
    }

    #[test]
    fn reads_tables_and_skips_placeholders() {
        let md = "## Action items\n\n| Task | Owner | Due |\n|---|---|---|\n| Update page | Sam | Friday |\n| Send recap | **Lee** | - |\n\n**Next Steps**\n\n- None\n- Not discussed\n";
        assert_eq!(extract_items(md), vec!["Update page — Sam — Friday", "Send recap — Lee"]);
    }

    #[test]
    fn ids_are_stable_and_ignore_spacing_and_case() {
        assert_eq!(item_id("m1", "Send the deck"), item_id("m1", "send  the   DECK"));
        assert_ne!(item_id("m1", "Send the deck"), item_id("m2", "Send the deck"));
        assert_eq!(item_id("m1", "x").len(), 16);
    }
}
