use super::defaults;
use super::types::Template;
use std::path::PathBuf;
use log::{debug, info, warn};
use once_cell::sync::Lazy;
use std::sync::RwLock;

// Global storage for the bundled templates directory path
static BUNDLED_TEMPLATES_DIR: Lazy<RwLock<Option<PathBuf>>> = Lazy::new(|| RwLock::new(None));

/// Set the bundled templates directory path (called once at app startup)
pub fn set_bundled_templates_dir(path: PathBuf) {
    info!("Bundled templates directory set to: {:?}", path);
    if let Ok(mut dir) = BUNDLED_TEMPLATES_DIR.write() {
        *dir = Some(path);
    }
}

/// Get the user's custom templates directory path
///
/// Returns the platform-specific application data directory for custom templates:
/// - macOS: ~/Library/Application Support/Neato_Rewind/templates/
/// - Windows: %APPDATA%\Neato_Rewind\templates\
/// - Linux: ~/.local/share/Neato_Rewind/templates/
fn get_custom_templates_dir() -> Option<PathBuf> {
    let mut path = dirs::data_dir()?;
    path.push(crate::branding::DATA_FOLDER_NAME);
    path.push("templates");
    Some(path)
}

/// Load a template from the bundled resources directory
///
/// # Arguments
/// * `template_id` - Template identifier (without .json extension)
///
/// # Returns
/// The template JSON content if found, None otherwise
fn load_bundled_template(template_id: &str) -> Option<String> {
    let bundled_dir = BUNDLED_TEMPLATES_DIR.read().ok()?.clone()?;
    let template_path = bundled_dir.join(format!("{}.json", template_id));

    debug!("Checking for bundled template at: {:?}", template_path);

    match std::fs::read_to_string(&template_path) {
        Ok(content) => {
            info!("Loaded bundled template '{}' from {:?}", template_id, template_path);
            Some(content)
        }
        Err(e) => {
            debug!("No bundled template '{}' found: {}", template_id, e);
            None
        }
    }
}

/// Load a template from the user's custom templates directory
///
/// # Arguments
/// * `template_id` - Template identifier (without .json extension)
///
/// # Returns
/// The template JSON content if found, None otherwise
fn load_custom_template(template_id: &str) -> Option<String> {
    let custom_dir = get_custom_templates_dir()?;
    let template_path = custom_dir.join(format!("{}.json", template_id));

    debug!("Checking for custom template at: {:?}", template_path);

    match std::fs::read_to_string(&template_path) {
        Ok(content) => {
            info!("Loaded custom template '{}' from {:?}", template_id, template_path);
            Some(content)
        }
        Err(e) => {
            debug!("No custom template '{}' found: {}", template_id, e);
            None
        }
    }
}

/// Load and parse a template by identifier
///
/// This function implements a fallback strategy:
/// 1. Check user's custom templates directory
/// 2. Check bundled resources directory (app templates)
/// 3. Fall back to built-in embedded templates
/// 4. Return error if not found in any location
///
/// # Arguments
/// * `template_id` - Template identifier (e.g., "daily_standup", "standard_meeting")
///
/// # Returns
/// Parsed and validated Template struct
pub fn get_template(template_id: &str) -> Result<Template, String> {
    info!("Loading template: {}", template_id);

    // Try custom template first, then bundled, then built-in
    let json_content = if let Some(custom_content) = load_custom_template(template_id) {
        debug!("Using custom template for '{}'", template_id);
        custom_content
    } else if let Some(bundled_content) = load_bundled_template(template_id) {
        debug!("Using bundled template for '{}'", template_id);
        bundled_content
    } else if let Some(builtin_content) = defaults::get_builtin_template(template_id) {
        debug!("Using built-in template for '{}'", template_id);
        builtin_content.to_string()
    } else {
        return Err(format!(
            "Template '{}' not found. Available templates: {}",
            template_id,
            list_template_ids().join(", ")
        ));
    };

    // Parse and validate
    validate_and_parse_template(&json_content)
}

/// Validate and parse template JSON
///
/// # Arguments
/// * `json_content` - Raw JSON string
///
/// # Returns
/// Parsed and validated Template struct
pub fn validate_and_parse_template(json_content: &str) -> Result<Template, String> {
    let template: Template = serde_json::from_str(json_content)
        .map_err(|e| format!("Failed to parse template JSON: {}", e))?;

    template.validate()?;

    Ok(template)
}

/// List all available template identifiers
///
/// Returns a combined list of:
/// - Built-in template IDs
/// - Bundled template IDs (from app resources)
/// - Custom template IDs (from user's data directory)
pub fn list_template_ids() -> Vec<String> {
    let mut ids: Vec<String> = defaults::list_builtin_template_ids()
        .into_iter()
        .map(|s| s.to_string())
        .collect();

    // Add bundled templates if directory is set
    if let Ok(bundled_dir_lock) = BUNDLED_TEMPLATES_DIR.read() {
        if let Some(bundled_dir) = bundled_dir_lock.as_ref() {
            if bundled_dir.exists() {
                match std::fs::read_dir(bundled_dir) {
                    Ok(entries) => {
                        for entry in entries.flatten() {
                            if let Some(filename) = entry.file_name().to_str() {
                                if filename.ends_with(".json") {
                                    let id = filename.trim_end_matches(".json").to_string();
                                    if !ids.contains(&id) {
                                        ids.push(id);
                                    }
                                }
                            }
                        }
                    }
                    Err(e) => {
                        warn!("Failed to read bundled templates directory: {}", e);
                    }
                }
            }
        }
    }

    // Add custom templates if directory exists
    if let Some(custom_dir) = get_custom_templates_dir() {
        if custom_dir.exists() {
            match std::fs::read_dir(&custom_dir) {
                Ok(entries) => {
                    for entry in entries.flatten() {
                        if let Some(filename) = entry.file_name().to_str() {
                            if filename.ends_with(".json") && !filename.starts_with('.') {
                                let id = filename.trim_end_matches(".json").to_string();
                                if !ids.contains(&id) {
                                    ids.push(id);
                                }
                            }
                        }
                    }
                }
                Err(e) => {
                    warn!("Failed to read custom templates directory: {}", e);
                }
            }
        }
    }

    ids.sort();
    ids
}

/// Template IDs that ship with the app (embedded or bundled). People can
/// copy these but not overwrite or delete them.
pub fn is_reserved_id(template_id: &str) -> bool {
    if defaults::get_builtin_template(template_id).is_some() {
        return true;
    }
    BUNDLED_TEMPLATES_DIR
        .read()
        .ok()
        .and_then(|dir| dir.clone())
        .map(|dir| dir.join(format!("{}.json", template_id)).is_file())
        .unwrap_or(false)
}

/// True when the template comes from the person's own templates folder.
pub fn is_custom_id(template_id: &str) -> bool {
    is_safe_id(template_id)
        && get_custom_templates_dir()
            .map(|dir| dir.join(format!("{}.json", template_id)).is_file())
            .unwrap_or(false)
}

/// IDs are file names, so only lowercase letters, digits, `_` and `-`.
pub fn is_safe_id(template_id: &str) -> bool {
    !template_id.is_empty()
        && template_id.len() <= 64
        && template_id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
}

/// Turn a template name into a file-safe ID: "Client Kickoff!" -> "client_kickoff".
pub fn slugify(name: &str) -> String {
    let mut slug = String::new();
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c.to_ascii_lowercase());
        } else if !slug.ends_with('_') && !slug.is_empty() {
            slug.push('_');
        }
        if slug.len() >= 48 {
            break;
        }
    }
    let slug = slug.trim_end_matches('_').to_string();
    if slug.is_empty() { "custom_format".to_string() } else { slug }
}

/// A new ID for a template called `name` that clashes with no existing template.
pub fn new_custom_id(name: &str) -> String {
    let base = slugify(name);
    let taken = list_template_ids();
    if !taken.contains(&base) {
        return base;
    }
    (2..)
        .map(|n| format!("{}_{}", base, n))
        .find(|id| !taken.contains(id))
        .expect("an unused ID exists")
}

/// Write a template to the person's templates folder.
pub fn save_custom_template(template_id: &str, template: &Template) -> Result<(), String> {
    if !is_safe_id(template_id) || is_reserved_id(template_id) {
        return Err("That format can't be changed. Make a copy of it instead.".to_string());
    }
    template.validate()?;
    let dir = get_custom_templates_dir()
        .ok_or_else(|| "Couldn't find the folder for your summary formats.".to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create the summary formats folder: {}", e))?;
    let json = serde_json::to_string_pretty(template).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{}.json", template_id));
    let tmp = dir.join(format!(".{}.json.tmp", template_id));
    std::fs::write(&tmp, json).map_err(|e| format!("Couldn't save the format: {}", e))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Couldn't save the format: {}", e))?;
    info!("Saved custom template '{}'", template_id);
    Ok(())
}

/// Remove a template from the person's templates folder.
pub fn delete_custom_template(template_id: &str) -> Result<(), String> {
    if !is_custom_id(template_id) {
        return Err("Only formats you made can be deleted.".to_string());
    }
    let dir = get_custom_templates_dir()
        .ok_or_else(|| "Couldn't find the folder for your summary formats.".to_string())?;
    std::fs::remove_file(dir.join(format!("{}.json", template_id)))
        .map_err(|e| format!("Couldn't delete the format: {}", e))?;
    info!("Deleted custom template '{}'", template_id);
    Ok(())
}

/// List all available templates with their metadata
///
/// Returns a list of (id, name, description) tuples
pub fn list_templates() -> Vec<(String, String, String)> {
    let mut templates = Vec::new();

    for id in list_template_ids() {
        match get_template(&id) {
            Ok(template) => {
                templates.push((id, template.name, template.description));
            }
            Err(e) => {
                warn!("Failed to load template '{}': {}", id, e);
            }
        }
    }

    templates
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_get_builtin_template() {
        let template = get_template("daily_standup");
        assert!(template.is_ok());

        let template = template.unwrap();
        assert_eq!(template.name, "Daily Standup");
        assert!(!template.sections.is_empty());
    }

    #[test]
    fn test_get_nonexistent_template() {
        let result = get_template("nonexistent_template");
        assert!(result.is_err());
    }

    #[test]
    fn test_list_template_ids() {
        let ids = list_template_ids();
        assert!(ids.contains(&"daily_standup".to_string()));
        assert!(ids.contains(&"standard_meeting".to_string()));
    }

    #[test]
    fn slugs_and_ids_are_file_safe() {
        assert_eq!(slugify("Client Kickoff!"), "client_kickoff");
        assert_eq!(slugify("  1:1 — Weekly  "), "1_1_weekly");
        assert_eq!(slugify("???"), "custom_format");
        assert!(is_safe_id("client_kickoff-2"));
        assert!(!is_safe_id("../evil"));
        assert!(!is_safe_id("Has Caps"));
        assert!(is_reserved_id("standard_meeting"));
        assert_ne!(new_custom_id("Standard Meeting"), "standard_meeting");
    }

    #[test]
    fn test_validate_invalid_json() {
        let result = validate_and_parse_template("invalid json");
        assert!(result.is_err());
    }
}
