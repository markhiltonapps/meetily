//! Saving exported meeting documents (PDF and Word, built in the UI) to the
//! Downloads folder, and opening or showing them afterwards.
//!
//! Only `.pdf` and `.docx` files are written, never over an existing file
//! ("Notes (2).pdf" instead), and only files in the export folder can be
//! opened or shown from here.

use std::path::{Path, PathBuf};

use log::{info, warn};
use tauri::{AppHandle, Manager, Runtime};

const ALLOWED_EXTENSIONS: [&str; 2] = ["pdf", "docx"];
/// Exports are small; this guards against something going badly wrong.
const MAX_EXPORT_BYTES: usize = 200 * 1024 * 1024;

fn export_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let paths = app.path();
    paths
        .download_dir()
        .or_else(|_| paths.document_dir())
        // Some Linux desktops never set up the standard folders; make the
        // usual ~/Downloads rather than hide the file in app data.
        .or_else(|_| paths.home_dir().map(|home| home.join("Downloads")))
        .or_else(|_| paths.app_data_dir())
        .map_err(|e| format!("Couldn't find a folder to save to: {e}"))
}

/// A plain file name with an allowed extension: no folders, no characters
/// Windows or macOS reject, not empty.
fn safe_file_name(name: &str) -> Result<(String, String), String> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let (stem, extension) = base
        .rsplit_once('.')
        .ok_or_else(|| "The file needs a .pdf or .docx ending.".to_string())?;
    let extension = extension.to_ascii_lowercase();
    if !ALLOWED_EXTENSIONS.contains(&extension.as_str()) {
        return Err("Only PDF and Word files can be saved here.".to_string());
    }
    let stem: String = stem
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let stem = stem.trim_matches(|c| c == '.' || c == ' ').chars().take(120).collect::<String>();
    let stem = if stem.is_empty() { "Meeting notes".to_string() } else { stem };
    Ok((stem, extension))
}

/// "Notes.pdf", or "Notes (2).pdf" when that is taken, and so on.
fn unused_path(dir: &Path, stem: &str, extension: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.{extension}"));
    if !first.exists() {
        return first;
    }
    (2..10_000)
        .map(|n| dir.join(format!("{stem} ({n}).{extension}")))
        .find(|path| !path.exists())
        .unwrap_or(first)
}

#[tauri::command]
pub async fn save_export_file<R: Runtime>(
    app: AppHandle<R>,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    if bytes.is_empty() || bytes.len() > MAX_EXPORT_BYTES {
        return Err("The exported file came out empty or too large.".to_string());
    }
    let (stem, extension) = safe_file_name(&file_name)?;
    let dir = export_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't open the folder to save to: {e}"))?;
    let path = unused_path(&dir, &stem, &extension);

    // Write next to the target and rename, so a half-written file never
    // appears under the real name.
    let temp = dir.join(format!(".{stem}.{extension}.part"));
    std::fs::write(&temp, &bytes).map_err(|e| format!("Couldn't save the file: {e}"))?;
    if let Err(e) = std::fs::rename(&temp, &path) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("Couldn't save the file: {e}"));
    }
    info!("Saved a {} export ({} bytes)", extension, bytes.len());
    Ok(path.to_string_lossy().to_string())
}

/// The file must be an export we could have written: in the export folder,
/// with an allowed extension, and still there.
fn checked_export_path<R: Runtime>(app: &AppHandle<R>, path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    let dir = export_dir(app)?;
    let parent_ok = path
        .parent()
        .and_then(|parent| parent.canonicalize().ok())
        .zip(dir.canonicalize().ok())
        .map(|(parent, dir)| parent == dir)
        .unwrap_or(false);
    let extension_ok = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| ALLOWED_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false);
    if !parent_ok || !extension_ok {
        return Err("That file can't be opened from here.".to_string());
    }
    if !path.is_file() {
        return Err("The file has been moved or deleted.".to_string());
    }
    Ok(path)
}

/// Open the exported file in its usual app.
#[tauri::command]
pub async fn open_export_file<R: Runtime>(app: AppHandle<R>, path: String) -> Result<(), String> {
    let path = checked_export_path(&app, &path)?;
    tauri::async_runtime::spawn_blocking(move || open::that_detached(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Couldn't open the file: {e}"))
}

/// Show the exported file in Finder / File Explorer / the file manager.
#[tauri::command]
pub async fn show_in_folder<R: Runtime>(app: AppHandle<R>, path: String) -> Result<(), String> {
    let path = checked_export_path(&app, &path)?;

    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg("-R").arg(&path).spawn();

    #[cfg(target_os = "windows")]
    let result = {
        use std::os::windows::process::CommandExt;
        let mut arg = std::ffi::OsString::from("/select,\"");
        arg.push(path.as_os_str());
        arg.push("\"");
        std::process::Command::new("explorer").raw_arg(arg).spawn()
    };

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let result = std::process::Command::new("xdg-open")
        .arg(path.parent().unwrap_or(Path::new(".")))
        .spawn();

    result.map(|_| ()).map_err(|e| {
        warn!("Couldn't show the export in its folder: {e}");
        "Couldn't open the folder.".to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_names_are_made_safe() {
        assert_eq!(safe_file_name("Acme call - 2026-12-19.pdf").unwrap(), ("Acme call - 2026-12-19".into(), "pdf".into()));
        assert_eq!(safe_file_name("../../etc/Notes.DOCX").unwrap(), ("Notes".into(), "docx".into()));
        assert_eq!(safe_file_name("Q1: \"pricing\"?.pdf").unwrap().0, "Q1 pricing");
        assert_eq!(safe_file_name("....pdf").unwrap().0, "Meeting notes");
        assert!(safe_file_name("notes.exe").is_err());
        assert!(safe_file_name("notes").is_err());
    }

    #[test]
    fn existing_files_are_never_overwritten() {
        let dir = std::env::temp_dir().join(format!("neato-export-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(unused_path(&dir, "Notes", "pdf"), dir.join("Notes.pdf"));
        std::fs::write(dir.join("Notes.pdf"), b"x").unwrap();
        std::fs::write(dir.join("Notes (2).pdf"), b"x").unwrap();
        assert_eq!(unused_path(&dir, "Notes", "pdf"), dir.join("Notes (3).pdf"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
