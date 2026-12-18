//! Product branding constants for the native core.
//!
//! To rebrand or white-label the app, change these values together with
//! `tauri.conf.json` (productName, identifier, bundle metadata) and
//! `src/lib/brand.ts` on the frontend.

/// User-facing product name (window titles, notifications, tray tooltip).
pub const PRODUCT_NAME: &str = "Neato_Rewind";

/// Company that ships the product.
pub const COMPANY_NAME: &str = "Neato Ventures";

/// Folder name for data paths that are not scoped by Tauri's bundle
/// identifier (fallback model directories, custom templates, notification
/// settings). Keeping it distinct from upstream Meetily isolates both apps'
/// data when they are installed on the same machine.
pub const DATA_FOLDER_NAME: &str = "Neato_Rewind";

/// Lowercase slug for machine-facing names: audio device/context names,
/// temporary file prefixes, recordings folder.
pub const SLUG: &str = "neato_rewind";

/// HTTP user agent sent with model downloads, e.g. `Neato_Rewind/0.5.1`.
pub fn user_agent() -> String {
    format!("{}/{}", PRODUCT_NAME, env!("CARGO_PKG_VERSION"))
}

/// Default recordings folder name (inside Music, Movies or Documents).
pub const RECORDINGS_FOLDER_NAME: &str = "neato-rewind-recordings";
