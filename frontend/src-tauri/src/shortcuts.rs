//! System-wide keyboard shortcuts: start or stop recording (and bookmark a
//! moment) from any app, even while Neato_Rewind is hidden in the tray.
//!
//! The chosen keys are kept in `shortcuts.json` in the app data folder.
//! Shortcuts use the global-hotkey format, e.g. "CommandOrControl+Alt+R"
//! (Ctrl+Alt+R on Windows and Linux, Cmd+Option+R on a Mac).

use log::{info, warn};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::RwLock;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

const SETTINGS_FILE: &str = "shortcuts.json";
pub const DEFAULT_RECORD_TOGGLE: &str = "CommandOrControl+Alt+R";
pub const DEFAULT_BOOKMARK: &str = "CommandOrControl+Alt+B";

fn default_bookmark() -> String {
    DEFAULT_BOOKMARK.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutSettings {
    pub enabled: bool,
    /// Starts recording, or stops it when a recording is running.
    pub record_toggle: String,
    /// Bookmarks the current moment of a running recording.
    #[serde(default = "default_bookmark")]
    pub bookmark: String,
    /// Filled in when sent to the UI: false when another app already owns
    /// the keys or the system doesn't allow global shortcuts. Not stored.
    #[serde(default, skip_deserializing)]
    pub registered: bool,
    /// The same, for the bookmark keys. Not stored.
    #[serde(default, skip_deserializing)]
    pub bookmark_registered: bool,
}

impl Default for ShortcutSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            record_toggle: DEFAULT_RECORD_TOGGLE.to_string(),
            bookmark: default_bookmark(),
            registered: false,
            bookmark_registered: false,
        }
    }
}

static SETTINGS: RwLock<Option<ShortcutSettings>> = RwLock::new(None);

fn settings_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join(SETTINGS_FILE))
}

fn load_settings<R: Runtime>(app: &AppHandle<R>) -> ShortcutSettings {
    if let Some(cached) = SETTINGS.read().ok().and_then(|s| s.clone()) {
        return cached;
    }
    let loaded = settings_path(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str::<ShortcutSettings>(&text).ok())
        .unwrap_or_default();
    if let Ok(mut slot) = SETTINGS.write() {
        *slot = Some(loaded.clone());
    }
    loaded
}

fn save_settings<R: Runtime>(app: &AppHandle<R>, settings: &ShortcutSettings) -> Result<(), String> {
    if let Some(path) = settings_path(app) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
        std::fs::write(&path, text).map_err(|e| format!("Could not save shortcut settings: {}", e))?;
    }
    if let Ok(mut slot) = SETTINGS.write() {
        *slot = Some(settings.clone());
    }
    Ok(())
}

fn parse(keys: &str) -> Result<Shortcut, String> {
    Shortcut::from_str(keys).map_err(|_| format!("\"{}\" isn't a shortcut the system understands.", keys))
}

/// Called by the global-shortcut plugin for every registered shortcut.
pub fn handle<R: Runtime>(app: &AppHandle<R>, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state != ShortcutState::Pressed {
        return;
    }
    let settings = load_settings(app);
    if !settings.enabled {
        return;
    }
    if parse(&settings.record_toggle).map(|s| &s == shortcut).unwrap_or(false) {
        info!("Shortcut: toggling recording");
        crate::tray::toggle_recording(app);
    } else if parse(&settings.bookmark).map(|s| &s == shortcut).unwrap_or(false) {
        // Does nothing (beyond a log line) when no recording is running.
        if let Err(e) = crate::bookmarks::bookmark_now(app, None) {
            info!("Shortcut: bookmark skipped: {}", e);
        }
    }
}

/// Register the saved shortcuts. Called once at startup.
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let settings = load_settings(app);
    if !settings.enabled {
        return;
    }
    for (what, keys) in [("recording", &settings.record_toggle), ("bookmark", &settings.bookmark)] {
        match parse(keys).and_then(|s| app.global_shortcut().register(s).map_err(|e| e.to_string())) {
            Ok(()) => info!("Shortcut registered: {}", keys),
            Err(e) => warn!("Could not register the {} shortcut {}: {}", what, keys, e),
        }
    }
}

fn is_registered<R: Runtime>(app: &AppHandle<R>, keys: &str) -> bool {
    parse(keys).map(|s| app.global_shortcut().is_registered(s)).unwrap_or(false)
}

fn with_status<R: Runtime>(app: &AppHandle<R>, mut settings: ShortcutSettings) -> ShortcutSettings {
    settings.registered = settings.enabled && is_registered(app, &settings.record_toggle);
    settings.bookmark_registered = settings.enabled && is_registered(app, &settings.bookmark);
    settings
}

#[tauri::command]
pub async fn get_shortcut_settings<R: Runtime>(app: AppHandle<R>) -> Result<ShortcutSettings, String> {
    Ok(with_status(&app, load_settings(&app)))
}

/// Turn the shortcuts on or off, or change their keys. The new keys are
/// tried before anything is saved, so a combination another app already owns
/// is reported instead of silently not working. `bookmark` left out keeps
/// the current bookmark keys.
#[tauri::command]
pub async fn set_shortcut_settings<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
    record_toggle: String,
    bookmark: Option<String>,
) -> Result<ShortcutSettings, String> {
    let current = load_settings(&app);
    let record_toggle = record_toggle.trim().to_string();
    let bookmark = bookmark
        .map(|b| b.trim().to_string())
        .filter(|b| !b.is_empty())
        .unwrap_or_else(|| current.bookmark.clone());
    let new_record = parse(&record_toggle)?;
    let new_bookmark = parse(&bookmark)?;
    if new_record == new_bookmark {
        return Err("Recording and bookmarking need different keys.".to_string());
    }
    let manager = app.global_shortcut();

    let old: Vec<Shortcut> = [&current.record_toggle, &current.bookmark]
        .into_iter()
        .filter_map(|keys| parse(keys).ok())
        .collect();
    for shortcut in &old {
        if manager.is_registered(*shortcut) {
            let _ = manager.unregister(*shortcut);
        }
    }
    if enabled {
        let mut done: Vec<Shortcut> = Vec::new();
        for (what, shortcut) in [("recording", new_record), ("bookmark", new_bookmark)] {
            if let Err(e) = manager.register(shortcut) {
                // Undo and put the old shortcuts back so nothing is lost.
                for registered in &done {
                    let _ = manager.unregister(*registered);
                }
                if current.enabled {
                    for shortcut in &old {
                        let _ = manager.register(*shortcut);
                    }
                }
                warn!("Could not register the {} shortcut: {}", what, e);
                return Err(format!(
                    "The {} keys are already used by another app or by the system. Try a different combination.",
                    what
                ));
            }
            done.push(shortcut);
        }
    }

    let settings = ShortcutSettings {
        enabled,
        record_toggle,
        bookmark,
        registered: false,
        bookmark_registered: false,
    };
    save_settings(&app, &settings)?;
    Ok(with_status(&app, settings))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_shortcut_parses() {
        assert!(parse(DEFAULT_RECORD_TOGGLE).is_ok());
        assert!(parse(DEFAULT_BOOKMARK).is_ok());
        assert_ne!(parse(DEFAULT_RECORD_TOGGLE).unwrap(), parse(DEFAULT_BOOKMARK).unwrap());
        assert!(parse("CommandOrControl+Shift+F9").is_ok());
        assert!(parse("not a shortcut+").is_err());
    }

    #[test]
    fn settings_round_trip_without_status() {
        let text = r#"{"enabled":false,"recordToggle":"Alt+F8","registered":true}"#;
        let settings: ShortcutSettings = serde_json::from_str(text).unwrap();
        assert!(!settings.enabled);
        assert_eq!(settings.record_toggle, "Alt+F8");
        assert!(!settings.registered);
        // Settings saved before bookmarks existed get the default keys.
        assert_eq!(settings.bookmark, DEFAULT_BOOKMARK);
    }
}
