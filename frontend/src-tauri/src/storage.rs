//! Storage: how much disk the app uses, and removing old meeting audio.
//!
//! Audio is by far the largest thing the app keeps. Removing a meeting's
//! audio keeps its transcript, summary and notes; it only means the meeting
//! can't be transcribed again. Cleanup is off until the person turns it on.
//!
//! Only folders the app made are touched: a meeting folder must hold the
//! `metadata.json` the app writes when recording or importing. Inside it,
//! only audio files at the top level and the `.checkpoints` folder are
//! removed. Transcripts, metadata and the database are never deleted.

use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::Duration;

use chrono::{DateTime, Utc};
use log::{info, warn};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use crate::audio::constants::AUDIO_EXTENSIONS;
use crate::state::AppState;

const SETTINGS_FILE: &str = "storage_cleanup.json";
const DEFAULT_KEEP_DAYS: u32 = 30;
/// First automatic cleanup after launch, then every few hours.
const FIRST_RUN_AFTER: Duration = Duration::from_secs(90);
const RUN_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastCleanup {
    pub at: String,
    pub files_deleted: u32,
    pub bytes_freed: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_keep_days")]
    pub keep_audio_days: u32,
    #[serde(default)]
    pub last_cleanup: Option<LastCleanup>,
}

fn default_keep_days() -> u32 {
    DEFAULT_KEEP_DAYS
}

impl Default for StorageSettings {
    fn default() -> Self {
        Self { enabled: false, keep_audio_days: DEFAULT_KEEP_DAYS, last_cleanup: None }
    }
}

static SETTINGS: RwLock<Option<StorageSettings>> = RwLock::new(None);

fn settings_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join(SETTINGS_FILE))
}

fn load_settings<R: Runtime>(app: &AppHandle<R>) -> StorageSettings {
    if let Some(cached) = SETTINGS.read().ok().and_then(|s| s.clone()) {
        return cached;
    }
    let settings: StorageSettings = settings_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    if let Ok(mut cache) = SETTINGS.write() {
        *cache = Some(settings.clone());
    }
    settings
}

fn save_settings<R: Runtime>(app: &AppHandle<R>, settings: &StorageSettings) -> Result<(), String> {
    let path = settings_path(app).ok_or("Could not find the app data folder")?;
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("Could not save storage settings: {}", e))?;
    if let Ok(mut cache) = SETTINGS.write() {
        *cache = Some(settings.clone());
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Files

fn is_audio_file(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .map(|e| AUDIO_EXTENSIONS.contains(&e.to_string_lossy().to_lowercase().as_str()))
            .unwrap_or(false)
}

/// A meeting folder the app made (it holds the app's metadata.json).
pub fn is_app_meeting_folder(folder: &Path) -> bool {
    folder.is_dir() && folder.join("metadata.json").is_file()
}

/// Total size of a folder and everything in it.
pub fn dir_size(path: &Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return 0 };
    if meta.is_file() {
        return meta.len();
    }
    if !meta.is_dir() {
        return 0;
    }
    std::fs::read_dir(path)
        .map(|entries| entries.flatten().map(|e| dir_size(&e.path())).sum())
        .unwrap_or(0)
}

/// Bytes of audio in a meeting folder: top-level audio files and checkpoints.
pub fn audio_bytes(folder: &Path) -> u64 {
    let top: u64 = std::fs::read_dir(folder)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| is_audio_file(p))
                .map(|p| p.metadata().map(|m| m.len()).unwrap_or(0))
                .sum()
        })
        .unwrap_or(0);
    top + dir_size(&folder.join(".checkpoints"))
}

/// Remove a meeting folder's audio, keeping everything else.
/// Returns (files removed, bytes freed).
pub fn delete_audio_in(folder: &Path) -> (u32, u64) {
    if !is_app_meeting_folder(folder) {
        return (0, 0);
    }
    let mut files = 0;
    let mut bytes = 0;
    if let Ok(entries) = std::fs::read_dir(folder) {
        for path in entries.flatten().map(|e| e.path()).filter(|p| is_audio_file(p)) {
            let size = path.metadata().map(|m| m.len()).unwrap_or(0);
            match std::fs::remove_file(&path) {
                Ok(()) => {
                    files += 1;
                    bytes += size;
                }
                Err(e) => warn!("Storage: could not remove an audio file: {}", e),
            }
        }
    }
    let checkpoints = folder.join(".checkpoints");
    if checkpoints.is_dir() {
        let size = dir_size(&checkpoints);
        match std::fs::remove_dir_all(&checkpoints) {
            Ok(()) => {
                files += 1;
                bytes += size;
            }
            Err(e) => warn!("Storage: could not remove checkpoints: {}", e),
        }
    }
    (files, bytes)
}

fn older_than(created_at: &str, days: u32, now: DateTime<Utc>) -> bool {
    DateTime::parse_from_rfc3339(created_at)
        .map(|d| now.signed_duration_since(d.with_timezone(&Utc)).num_days() >= days as i64)
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// Commands

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageOverview {
    /// Meeting audio, in bytes, and how many meetings still have audio.
    pub audio_bytes: u64,
    pub meetings_with_audio: u32,
    /// Audio of meetings older than `older_than_days`.
    pub old_audio_bytes: u64,
    pub old_audio_meetings: u32,
    pub older_than_days: u32,
    /// Transcripts and metadata in meeting folders, plus the database.
    pub notes_bytes: u64,
    /// Downloaded transcription and summary models.
    pub models_bytes: u64,
    /// Everything else in the app data folder (cache, logs, settings).
    pub other_bytes: u64,
    pub recordings_folder: String,
    pub settings: StorageSettings,
}

struct MeetingFolder {
    created_at: String,
    folder: PathBuf,
}

async fn meeting_folders(state: &AppState) -> Result<Vec<MeetingFolder>, String> {
    let rows: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT created_at, folder_path FROM meetings WHERE folder_path IS NOT NULL AND folder_path != ''")
            .fetch_all(state.db_manager.pool())
            .await
            .map_err(|e| format!("Could not read your meetings: {}", e))?;
    Ok(rows
        .into_iter()
        .filter_map(|(created_at, folder)| folder.map(|f| MeetingFolder { created_at, folder: PathBuf::from(f) }))
        .collect())
}

/// How much disk the app uses, broken down.
#[tauri::command]
pub async fn get_storage_overview<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    older_than_days: Option<u32>,
) -> Result<StorageOverview, String> {
    let settings = load_settings(&app);
    let days = older_than_days.unwrap_or(settings.keep_audio_days).max(1);
    let folders = meeting_folders(&state).await?;
    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let recordings_folder = crate::audio::recording_preferences::load_recording_preferences(&app)
        .await
        .map(|p| p.save_folder)
        .unwrap_or_else(|_| crate::audio::recording_preferences::get_default_recordings_folder());

    tauri::async_runtime::spawn_blocking(move || {
        let now = Utc::now();
        let (mut audio, mut meetings_with_audio, mut old_audio, mut old_meetings, mut notes) = (0u64, 0u32, 0u64, 0u32, 0u64);
        for meeting in &folders {
            if !meeting.folder.is_dir() {
                continue;
            }
            let meeting_audio = audio_bytes(&meeting.folder);
            notes += dir_size(&meeting.folder).saturating_sub(meeting_audio);
            if meeting_audio > 0 {
                audio += meeting_audio;
                meetings_with_audio += 1;
                if older_than(&meeting.created_at, days, now) && is_app_meeting_folder(&meeting.folder) {
                    old_audio += meeting_audio;
                    old_meetings += 1;
                }
            }
        }
        let database: u64 = std::fs::read_dir(&app_data)
            .map(|entries| {
                entries
                    .flatten()
                    .filter(|e| e.file_name().to_string_lossy().starts_with("meeting_minutes.sqlite"))
                    .map(|e| dir_size(&e.path()))
                    .sum()
            })
            .unwrap_or(0);
        let models = dir_size(&app_data.join("models"));
        let other = dir_size(&app_data).saturating_sub(models + database);
        StorageOverview {
            audio_bytes: audio,
            meetings_with_audio,
            old_audio_bytes: old_audio,
            old_audio_meetings: old_meetings,
            older_than_days: days,
            notes_bytes: notes + database,
            models_bytes: models,
            other_bytes: other,
            recordings_folder: recordings_folder.to_string_lossy().to_string(),
            settings,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Turn automatic cleanup on or off, and choose how long audio is kept.
#[tauri::command]
pub async fn set_storage_cleanup<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
    keep_audio_days: u32,
) -> Result<StorageSettings, String> {
    let mut settings = load_settings(&app);
    settings.enabled = enabled;
    settings.keep_audio_days = keep_audio_days.clamp(1, 3650);
    save_settings(&app, &settings)?;
    info!("Storage: automatic audio cleanup {} ({} days)", if enabled { "on" } else { "off" }, settings.keep_audio_days);
    Ok(settings)
}

async fn run_cleanup<R: Runtime>(app: &AppHandle<R>, state: &AppState, days: u32) -> Result<LastCleanup, String> {
    let days = days.max(1);
    let folders = meeting_folders(state).await?;
    let (files_deleted, bytes_freed) = tauri::async_runtime::spawn_blocking(move || {
        let now = Utc::now();
        folders
            .iter()
            .filter(|m| older_than(&m.created_at, days, now))
            .map(|m| delete_audio_in(&m.folder))
            .fold((0u32, 0u64), |(f, b), (df, db)| (f + df, b + db))
    })
    .await
    .map_err(|e| e.to_string())?;

    let result = LastCleanup { at: Utc::now().to_rfc3339(), files_deleted, bytes_freed };
    let mut settings = load_settings(app);
    settings.last_cleanup = Some(result.clone());
    save_settings(app, &settings)?;
    info!("Storage: removed {} audio item(s), freed {} bytes", files_deleted, bytes_freed);
    Ok(result)
}

/// Remove the audio of meetings older than `older_than_days` now.
#[tauri::command]
pub async fn delete_old_audio<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    older_than_days: u32,
) -> Result<LastCleanup, String> {
    run_cleanup(&app, &state, older_than_days).await
}

/// Run the automatic cleanup now and then, when it is turned on.
pub fn start_auto_cleanup<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_RUN_AFTER).await;
        loop {
            let settings = load_settings(&app);
            if settings.enabled {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Err(e) = run_cleanup(&app, &state, settings.keep_audio_days).await {
                        warn!("Storage: automatic cleanup failed: {}", e);
                    }
                }
            }
            tokio::time::sleep(RUN_EVERY).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn meeting_folder(dir: &Path, with_metadata: bool) -> PathBuf {
        let folder = dir.join("Call_2026-01-01_10-00");
        fs::create_dir_all(folder.join(".checkpoints")).unwrap();
        fs::write(folder.join("audio.mp4"), vec![0u8; 1000]).unwrap();
        fs::write(folder.join(".checkpoints/audio_chunk_000.mp4"), vec![0u8; 200]).unwrap();
        fs::write(folder.join("transcripts.json"), b"{\"segments\":[]}").unwrap();
        if with_metadata {
            fs::write(folder.join("metadata.json"), b"{}").unwrap();
        }
        folder
    }

    #[test]
    fn deletes_audio_and_keeps_transcripts() {
        let dir = tempfile::tempdir().unwrap();
        let folder = meeting_folder(dir.path(), true);
        assert_eq!(audio_bytes(&folder), 1200);
        let (files, bytes) = delete_audio_in(&folder);
        assert_eq!((files, bytes), (2, 1200));
        assert!(!folder.join("audio.mp4").exists());
        assert!(!folder.join(".checkpoints").exists());
        assert!(folder.join("transcripts.json").exists());
        assert!(folder.join("metadata.json").exists());
        assert_eq!(audio_bytes(&folder), 0);
    }

    #[test]
    fn leaves_folders_the_app_did_not_make() {
        let dir = tempfile::tempdir().unwrap();
        let folder = meeting_folder(dir.path(), false);
        assert_eq!(delete_audio_in(&folder), (0, 0));
        assert!(folder.join("audio.mp4").exists());
    }

    #[test]
    fn age_is_measured_in_whole_days() {
        let now = DateTime::parse_from_rfc3339("2026-12-19T12:00:00Z").unwrap().with_timezone(&Utc);
        assert!(older_than("2026-11-19T12:00:00+00:00", 30, now));
        assert!(!older_than("2026-11-20T12:00:01+00:00", 30, now));
        assert!(!older_than("not a date", 1, now));
    }
}
