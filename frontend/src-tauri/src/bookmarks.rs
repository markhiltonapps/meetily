//! Bookmarks: mark "this bit matters" while a meeting is being recorded.
//!
//! A bookmark is a point in the recording (seconds from the start, pauses
//! left out, the same clock as the transcript's `audio_start_time`). They are
//! kept next to the recording in `<meeting folder>/bookmarks.json`, so they
//! travel with the meeting and need no database change. The meeting page
//! highlights the transcript around each one, and summaries are asked to
//! cover the bookmarked moments.

use std::path::{Path, PathBuf};

use chrono::Utc;
use log::{info, warn};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime};

use crate::state::AppState;

const BOOKMARKS_FILE: &str = "bookmarks.json";
/// Two presses this close together count as one bookmark.
const SAME_MOMENT_SECONDS: f64 = 3.0;
const MAX_NOTE_CHARS: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    /// Seconds from the start of the recording.
    pub at_seconds: f64,
    /// When it was made (RFC 3339).
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct BookmarkFile {
    #[serde(default)]
    bookmarks: Vec<Bookmark>,
}

fn read_bookmarks(folder: &Path) -> Vec<Bookmark> {
    std::fs::read_to_string(folder.join(BOOKMARKS_FILE))
        .ok()
        .and_then(|text| serde_json::from_str::<BookmarkFile>(&text).ok())
        .map(|file| file.bookmarks)
        .unwrap_or_default()
}

fn write_bookmarks(folder: &Path, bookmarks: &[Bookmark]) -> Result<(), String> {
    let file = BookmarkFile { bookmarks: bookmarks.to_vec() };
    let text = serde_json::to_string_pretty(&file).map_err(|e| e.to_string())?;
    std::fs::write(folder.join(BOOKMARKS_FILE), text)
        .map_err(|e| format!("Couldn't save the bookmark: {e}"))
}

fn clean_note(note: Option<String>) -> Option<String> {
    note.map(|n| n.trim().chars().take(MAX_NOTE_CHARS).collect::<String>())
        .filter(|n| !n.is_empty())
}

/// Add a bookmark to the list, kept in time order. A press within a few
/// seconds of an existing bookmark updates that one instead (a double press
/// or a note added afterwards). Returns the bookmark as stored.
fn insert_bookmark(list: &mut Vec<Bookmark>, at_seconds: f64, note: Option<String>) -> Bookmark {
    let at_seconds = (at_seconds.max(0.0) * 10.0).round() / 10.0;
    if let Some(existing) = list
        .iter_mut()
        .find(|b| (b.at_seconds - at_seconds).abs() < SAME_MOMENT_SECONDS)
    {
        if note.is_some() {
            existing.note = note;
        }
        return existing.clone();
    }
    let bookmark = Bookmark { at_seconds, created_at: Utc::now().to_rfc3339(), note };
    list.push(bookmark.clone());
    list.sort_by(|a, b| a.at_seconds.partial_cmp(&b.at_seconds).unwrap_or(std::cmp::Ordering::Equal));
    bookmark
}

fn add_to_folder(folder: &Path, at_seconds: f64, note: Option<String>) -> Result<Bookmark, String> {
    let mut list = read_bookmarks(folder);
    let bookmark = insert_bookmark(&mut list, at_seconds, note);
    write_bookmarks(folder, &list)?;
    Ok(bookmark)
}

/// Bookmark the current moment of the running recording and tell the UI.
/// Used by the Bookmark button, the tray menu and the keyboard shortcut.
pub fn bookmark_now<R: Runtime>(app: &AppHandle<R>, note: Option<String>) -> Result<Bookmark, String> {
    let (folder, at_seconds) = crate::audio::recording_commands::current_recording_position()
        .ok_or_else(|| "Bookmarks can only be added while recording.".to_string())?;
    let folder: PathBuf = folder
        .ok_or_else(|| "The recording is still starting. Try again in a moment.".to_string())?;
    let bookmark = add_to_folder(&folder, at_seconds, clean_note(note))?;
    info!("Bookmark added at {:.1}s", bookmark.at_seconds);
    let _ = app.emit("bookmark-added", &bookmark);
    Ok(bookmark)
}

#[tauri::command]
pub async fn add_bookmark<R: Runtime>(app: AppHandle<R>, note: Option<String>) -> Result<Bookmark, String> {
    bookmark_now(&app, note)
}

/// Bookmarks of the recording that is running now (for the live view after
/// a page reload). Empty when nothing is being recorded.
#[tauri::command]
pub async fn get_current_bookmarks() -> Result<Vec<Bookmark>, String> {
    Ok(crate::audio::recording_commands::current_recording_position()
        .and_then(|(folder, _)| folder)
        .map(|folder| read_bookmarks(&folder))
        .unwrap_or_default())
}

async fn meeting_folder(state: &tauri::State<'_, AppState>, meeting_id: &str) -> Result<Option<PathBuf>, String> {
    let row: Option<(Option<String>,)> = sqlx::query_as("SELECT folder_path FROM meetings WHERE id = ?")
        .bind(meeting_id)
        .fetch_optional(state.db_manager.pool())
        .await
        .map_err(|e| {
            warn!("Couldn't look up the meeting folder: {e}");
            "Couldn't read this meeting's bookmarks.".to_string()
        })?;
    Ok(row
        .and_then(|(path,)| path)
        .map(PathBuf::from)
        .filter(|path| path.is_dir()))
}

/// Bookmarks saved with a meeting. Empty when it has none (or no folder).
#[tauri::command]
pub async fn get_meeting_bookmarks(
    state: tauri::State<'_, AppState>,
    meeting_id: String,
) -> Result<Vec<Bookmark>, String> {
    Ok(meeting_folder(&state, &meeting_id)
        .await?
        .map(|folder| read_bookmarks(&folder))
        .unwrap_or_default())
}

/// Remove one bookmark from a meeting.
#[tauri::command]
pub async fn delete_meeting_bookmark(
    state: tauri::State<'_, AppState>,
    meeting_id: String,
    at_seconds: f64,
) -> Result<Vec<Bookmark>, String> {
    let Some(folder) = meeting_folder(&state, &meeting_id).await? else {
        return Ok(Vec::new());
    };
    let mut list = read_bookmarks(&folder);
    list.retain(|b| (b.at_seconds - at_seconds).abs() > 0.05);
    write_bookmarks(&folder, &list)?;
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("neato-bookmarks-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn bookmarks_stay_in_time_order_and_merge_double_presses() {
        let mut list = Vec::new();
        insert_bookmark(&mut list, 120.0, None);
        insert_bookmark(&mut list, 30.04, None);
        insert_bookmark(&mut list, 121.5, Some("pricing".into()));
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].at_seconds, 30.0);
        assert_eq!(list[1].at_seconds, 120.0);
        assert_eq!(list[1].note.as_deref(), Some("pricing"));
        // A later press without a note keeps the note.
        insert_bookmark(&mut list, 119.0, None);
        assert_eq!(list[1].note.as_deref(), Some("pricing"));
    }

    #[test]
    fn bookmarks_are_saved_next_to_the_recording() {
        let folder = temp_folder("save");
        add_to_folder(&folder, 12.0, None).unwrap();
        add_to_folder(&folder, 75.0, clean_note(Some("  next steps  ".into()))).unwrap();
        let read = read_bookmarks(&folder);
        assert_eq!(read.len(), 2);
        assert_eq!(read[1].note.as_deref(), Some("next steps"));
        let text = std::fs::read_to_string(folder.join(BOOKMARKS_FILE)).unwrap();
        assert!(text.contains("\"atSeconds\""));
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn missing_or_broken_file_means_no_bookmarks() {
        let folder = temp_folder("broken");
        assert!(read_bookmarks(&folder).is_empty());
        std::fs::write(folder.join(BOOKMARKS_FILE), "not json").unwrap();
        assert!(read_bookmarks(&folder).is_empty());
        assert_eq!(clean_note(Some("   ".into())), None);
        let _ = std::fs::remove_dir_all(&folder);
    }
}
