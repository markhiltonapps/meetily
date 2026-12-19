use crate::state::AppState;
use crate::summary::llm_client::LLMProvider;
use crate::summary::templates::{self, Template, TemplateSection};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};
use log::{info, warn};

/// Template metadata for UI display
#[derive(Debug, Serialize, Deserialize)]
pub struct TemplateInfo {
    /// Template identifier (e.g., "daily_standup", "standard_meeting")
    pub id: String,

    /// Display name for the template
    pub name: String,

    /// Brief description of the template's purpose
    pub description: String,

    /// True for formats the person made (editable); false for built-in ones.
    #[serde(rename = "isCustom", default)]
    pub is_custom: bool,
}

/// Detailed template structure for preview/debugging
#[derive(Debug, Serialize, Deserialize)]
pub struct TemplateDetails {
    /// Template identifier
    pub id: String,

    /// Display name
    pub name: String,

    /// Description
    pub description: String,

    /// List of section titles in order
    pub sections: Vec<String>,
}

/// Lists all available templates
///
/// Returns templates from both built-in (embedded) and custom (user data directory) sources.
/// Templates are automatically discovered - no code changes needed to add new templates.
///
/// # Returns
/// Vector of TemplateInfo with id, name, and description for each template
#[tauri::command]
pub async fn api_list_templates<R: Runtime>(
    _app: tauri::AppHandle<R>,
) -> Result<Vec<TemplateInfo>, String> {
    info!("api_list_templates called");

    let templates = templates::list_templates();

    let template_infos: Vec<TemplateInfo> = templates
        .into_iter()
        .map(|(id, name, description)| TemplateInfo {
            is_custom: templates::is_custom_id(&id) && !templates::is_reserved_id(&id),
            id,
            name,
            description,
        })
        .collect();

    info!("Found {} available templates", template_infos.len());

    Ok(template_infos)
}

/// Gets detailed information about a specific template
///
/// # Arguments
/// * `template_id` - Template identifier (e.g., "daily_standup")
///
/// # Returns
/// TemplateDetails with full template structure
#[tauri::command]
pub async fn api_get_template_details<R: Runtime>(
    _app: tauri::AppHandle<R>,
    template_id: String,
) -> Result<TemplateDetails, String> {
    info!("api_get_template_details called for template_id: {}", template_id);

    let template = templates::get_template(&template_id)?;

    let section_titles: Vec<String> = template
        .sections
        .iter()
        .map(|section| section.title.clone())
        .collect();

    let details = TemplateDetails {
        id: template_id,
        name: template.name,
        description: template.description,
        sections: section_titles,
    };

    info!("Retrieved template details for '{}'", details.name);

    Ok(details)
}

/// Validates a custom template JSON string
///
/// Useful for template editor UI or validation before saving custom templates
///
/// # Arguments
/// * `template_json` - Raw JSON string of the template
///
/// # Returns
/// Ok(template_name) if valid, Err(error_message) if invalid
#[tauri::command]
pub async fn api_validate_template<R: Runtime>(
    _app: tauri::AppHandle<R>,
    template_json: String,
) -> Result<String, String> {
    info!("api_validate_template called");

    match templates::validate_and_parse_template(&template_json) {
        Ok(template) => {
            info!("Template '{}' validated successfully", template.name);
            Ok(template.name)
        }
        Err(e) => {
            warn!("Template validation failed: {}", e);
            Err(e)
        }
    }
}

// ---------------------------------------------------------------------------
// Editing summary formats
// ---------------------------------------------------------------------------

const DEFAULT_TEMPLATE_ID: &str = "standard_meeting";
const PREFERENCES_FILE: &str = "summary_formats.json";
const MAX_SECTIONS: usize = 20;

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FormatPreferences {
    default_template_id: Option<String>,
}

fn preferences_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join(PREFERENCES_FILE))
}

fn load_preferences<R: Runtime>(app: &AppHandle<R>) -> FormatPreferences {
    preferences_path(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn store_preferences<R: Runtime>(app: &AppHandle<R>, prefs: &FormatPreferences) -> Result<(), String> {
    let path = preferences_path(app).ok_or_else(|| "Couldn't find the app's data folder.".to_string())?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(prefs).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| format!("Couldn't save your default format: {}", e))
}

fn char_limit(label: &str, value: &str, max: usize) -> Result<(), String> {
    if value.chars().count() > max {
        return Err(format!("{} is too long (at most {} characters).", label, max));
    }
    Ok(())
}

/// Trim every field and check the sizes an editor can reasonably produce.
pub(crate) fn tidy_template(template: Template) -> Result<Template, String> {
    let template = Template {
        name: template.name.trim().to_string(),
        description: template.description.trim().to_string(),
        sections: template
            .sections
            .into_iter()
            .map(|section| TemplateSection {
                title: section.title.trim().to_string(),
                instruction: section.instruction.trim().trim_end_matches('.').trim().to_string(),
                format: section.format.trim().to_lowercase(),
                item_format: section.item_format.map(|f| f.trim().to_string()).filter(|f| !f.is_empty()),
                example_item_format: section
                    .example_item_format
                    .map(|f| f.trim().to_string())
                    .filter(|f| !f.is_empty()),
            })
            .collect(),
    };
    if template.name.is_empty() {
        return Err("Give the format a name.".to_string());
    }
    if template.description.is_empty() {
        return Err("Add a short description so you can tell formats apart.".to_string());
    }
    if template.sections.is_empty() {
        return Err("Add at least one section.".to_string());
    }
    if template.sections.len() > MAX_SECTIONS {
        return Err(format!("A format can have at most {} sections.", MAX_SECTIONS));
    }
    char_limit("The name", &template.name, 80)?;
    char_limit("The description", &template.description, 300)?;
    for (i, section) in template.sections.iter().enumerate() {
        if section.title.is_empty() {
            return Err(format!("Section {} needs a title.", i + 1));
        }
        if section.instruction.is_empty() {
            return Err(format!("Tell the AI what to write in \"{}\".", section.title));
        }
        char_limit(&format!("The title of section {}", i + 1), &section.title, 80)?;
        char_limit(&format!("The instructions for \"{}\"", section.title), &section.instruction, 1500)?;
    }
    template.validate()?;
    Ok(template)
}

/// The full format, for the editor.
#[tauri::command]
pub async fn api_get_template(template_id: String) -> Result<Template, String> {
    templates::get_template(&template_id)
}

/// Save a format the person made. With no `template_id`, a new one is
/// created; otherwise their existing format is replaced.
#[tauri::command]
pub async fn api_save_custom_template(
    template_id: Option<String>,
    template: Template,
) -> Result<TemplateInfo, String> {
    let template = tidy_template(template)?;
    let id = match template_id {
        Some(id) => {
            if !templates::is_custom_id(&id) || templates::is_reserved_id(&id) {
                return Err("Only formats you made can be changed. Make a copy instead.".to_string());
            }
            id
        }
        None => templates::new_custom_id(&template.name),
    };
    templates::save_custom_template(&id, &template)?;
    Ok(TemplateInfo { id, name: template.name, description: template.description, is_custom: true })
}

/// Delete a format the person made. If it was the default, the default
/// goes back to the standard format.
#[tauri::command]
pub async fn api_delete_custom_template<R: Runtime>(app: AppHandle<R>, template_id: String) -> Result<(), String> {
    if templates::is_reserved_id(&template_id) {
        return Err("Built-in formats can't be deleted.".to_string());
    }
    templates::delete_custom_template(&template_id)?;
    let mut prefs = load_preferences(&app);
    if prefs.default_template_id.as_deref() == Some(template_id.as_str()) {
        prefs.default_template_id = None;
        store_preferences(&app, &prefs)?;
    }
    Ok(())
}

/// The format new summaries start with. Falls back to the standard format
/// if the saved one no longer exists.
#[tauri::command]
pub async fn api_get_default_template<R: Runtime>(app: AppHandle<R>) -> Result<String, String> {
    let saved = load_preferences(&app).default_template_id;
    Ok(saved
        .filter(|id| templates::get_template(id).is_ok())
        .unwrap_or_else(|| DEFAULT_TEMPLATE_ID.to_string()))
}

#[tauri::command]
pub async fn api_set_default_template<R: Runtime>(app: AppHandle<R>, template_id: String) -> Result<(), String> {
    templates::get_template(&template_id)?;
    let mut prefs = load_preferences(&app);
    prefs.default_template_id = Some(template_id);
    store_preferences(&app, &prefs)
}

const DRAFT_SYSTEM_PROMPT: &str = r#"You design summary formats for meeting notes. A format is a list of sections; for each meeting, an AI fills in every section from the transcript.

Reply with JSON only, no other text, in exactly this shape:
{"name": "Short name", "description": "One sentence on when to use it", "sections": [{"title": "Section title", "instruction": "What to write in this section, as an instruction to the AI", "format": "paragraph"}]}

Rules:
- 3 to 8 sections, in the order a reader wants them.
- "format" is "paragraph" for prose, "list" for bullet points, or "string" for a single line.
- Instructions are specific and say what to leave out when it doesn't apply.
- Use plain English. No markdown in the JSON values."#;

fn draft_format_kind(value: Option<&str>) -> String {
    let v = value.unwrap_or("").trim().to_lowercase();
    if v.contains("list") || v.contains("bullet") || v.contains("table") {
        "list".to_string()
    } else if v == "string" || v.contains("line") || v.contains("short") {
        "string".to_string()
    } else {
        "paragraph".to_string()
    }
}

/// Read a format out of a model's reply, tolerating extra text around the
/// JSON and small mistakes in the section formats.
pub(crate) fn parse_drafted_template(reply: &str, request: &str) -> Result<Template, String> {
    let unusable = || "The AI's draft couldn't be read. Try again, or describe the format differently.".to_string();
    let start = reply.find('{').ok_or_else(unusable)?;
    let end = reply.rfind('}').ok_or_else(unusable)?;
    if end <= start {
        return Err(unusable());
    }
    let json: serde_json::Value = serde_json::from_str(&reply[start..=end]).map_err(|_| unusable())?;
    let text = |v: Option<&serde_json::Value>| v.and_then(|v| v.as_str()).map(str::trim).unwrap_or("").to_string();

    let sections: Vec<TemplateSection> = json
        .get("sections")
        .and_then(|s| s.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let title = text(item.get("title"));
                    let instruction = text(item.get("instruction").or_else(|| item.get("instructions")));
                    if title.is_empty() || instruction.is_empty() {
                        return None;
                    }
                    Some(TemplateSection {
                        title,
                        instruction,
                        format: draft_format_kind(item.get("format").and_then(|f| f.as_str())),
                        item_format: None,
                        example_item_format: None,
                    })
                })
                .take(12)
                .collect()
        })
        .unwrap_or_default();
    if sections.is_empty() {
        return Err(unusable());
    }

    let mut name = text(json.get("name"));
    if name.is_empty() {
        name = "My summary format".to_string();
    }
    let mut description = text(json.get("description"));
    if description.is_empty() {
        description = request.trim().chars().take(200).collect();
    }
    tidy_template(Template {
        name: name.chars().take(80).collect(),
        description: description.chars().take(300).collect(),
        sections,
    })
}

/// Let the AI draft a format from a plain description. Nothing is saved;
/// the editor shows the draft for the person to change and save.
#[tauri::command]
pub async fn api_draft_template<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    description: String,
) -> Result<Template, String> {
    let request = description.trim();
    if request.is_empty() {
        return Err("Describe the summary you want first.".to_string());
    }
    if request.chars().count() > 2000 {
        return Err("Keep the description under 2,000 characters.".to_string());
    }
    let pool = state.db_manager.pool();
    let prompt = format!("Design a summary format for this kind of meeting:\n\n{}", request);
    let reply = crate::ask::complete_with_configured_model(&app, pool, DRAFT_SYSTEM_PROMPT, &prompt).await?;
    parse_drafted_template(&reply, request)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplatePreview {
    pub markdown: String,
    /// True when the meeting was too long for the model and only its start was used.
    pub truncated: bool,
}

/// How much transcript (in rough tokens) one preview request can carry.
fn preview_budget(provider: &LLMProvider) -> usize {
    match provider {
        LLMProvider::BuiltInAI => 3_500,
        LLMProvider::Ollama => 5_000,
        _ => 24_000,
    }
}

/// Keep the start of `text` within `budget` rough tokens.
pub(crate) fn fit_to_budget(text: &str, budget: usize) -> (String, bool) {
    if crate::summary::processor::rough_token_count(text) <= budget {
        return (text.to_string(), false);
    }
    // rough_token_count is 0.35 tokens per character.
    let max_chars = (budget as f64 / 0.35) as usize;
    let cut: String = text.chars().take(max_chars).collect();
    let cut = match cut.rfind(char::is_whitespace) {
        Some(i) if i > max_chars / 2 => cut[..i].to_string(),
        _ => cut,
    };
    (cut, true)
}

/// Try a format on a meeting without saving anything: the meeting's own
/// summary and title stay as they are.
#[tauri::command]
pub async fn api_preview_template<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    meeting_id: String,
    template: Template,
) -> Result<TemplatePreview, String> {
    let template = tidy_template(template)?;
    let pool = state.db_manager.pool();
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT transcript FROM transcripts WHERE meeting_id = ?
         ORDER BY COALESCE(audio_start_time, 0), timestamp",
    )
    .bind(&meeting_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let transcript = rows.into_iter().map(|(t,)| t).collect::<Vec<_>>().join("\n");
    if transcript.trim().is_empty() {
        return Err("That meeting has no transcript to try the format on.".to_string());
    }

    let provider = crate::ask::configured_provider(pool).await?;
    let (source, truncated) = fit_to_budget(&transcript, preview_budget(&provider));
    let system_prompt = crate::summary::processor::build_final_report_system_prompt(
        &template.to_section_instructions(),
        &template.to_markdown_structure(),
    );
    let user_prompt = format!("<transcript_chunks>\n{}\n</transcript_chunks>\n", source);
    info!(
        "Previewing summary format '{}' on meeting {} (truncated: {})",
        template.name, meeting_id, truncated
    );
    let markdown = crate::ask::complete_with_configured_model(&app, pool, &system_prompt, &user_prompt)
        .await
        .map_err(|e| format!("The AI model couldn't write the preview: {}", e))?;
    if markdown.trim().is_empty() {
        return Err("The AI model returned an empty preview. Try again.".to_string());
    }
    Ok(TemplatePreview { markdown, truncated })
}

#[cfg(test)]
mod editor_tests {
    use super::*;

    fn section(title: &str, instruction: &str, format: &str) -> TemplateSection {
        TemplateSection {
            title: title.into(),
            instruction: instruction.into(),
            format: format.into(),
            item_format: None,
            example_item_format: None,
        }
    }

    #[test]
    fn tidy_trims_and_checks_fields() {
        let tidy = tidy_template(Template {
            name: "  Client kickoff ".into(),
            description: " For first calls ".into(),
            sections: vec![section(" Goals ", "List the client's goals. ", " List ")],
        })
        .unwrap();
        assert_eq!(tidy.name, "Client kickoff");
        assert_eq!(tidy.sections[0].title, "Goals");
        assert_eq!(tidy.sections[0].instruction, "List the client's goals");
        assert_eq!(tidy.sections[0].format, "list");

        let missing = tidy_template(Template {
            name: "X".into(),
            description: "Y".into(),
            sections: vec![section("Goals", "  ", "list")],
        });
        assert!(missing.unwrap_err().contains("Goals"));
    }

    #[test]
    fn drafts_are_read_from_messy_replies() {
        let reply = "Sure! Here it is:\n```json\n{\"name\": \"Sales call\", \"description\": \"\", \"sections\": [\
            {\"title\": \"Customer needs\", \"instruction\": \"What the customer wants\", \"format\": \"bullet list\"},\
            {\"title\": \"Budget\", \"instructions\": \"Budget if mentioned\", \"format\": \"one line\"},\
            {\"title\": \"\", \"instruction\": \"dropped\"},\
            {\"title\": \"Next steps\", \"instruction\": \"Agreed next steps\"}]}\n```";
        let template = parse_drafted_template(reply, "Sales discovery calls").unwrap();
        assert_eq!(template.name, "Sales call");
        assert_eq!(template.description, "Sales discovery calls");
        let formats: Vec<_> = template.sections.iter().map(|s| s.format.as_str()).collect();
        assert_eq!(formats, ["list", "string", "paragraph"]);
        assert!(parse_drafted_template("no json here", "x").is_err());
        assert!(parse_drafted_template("{\"sections\": []}", "x").is_err());
    }

    #[test]
    fn long_transcripts_are_cut_to_budget() {
        let (short, cut) = fit_to_budget("hello there", 100);
        assert_eq!((short.as_str(), cut), ("hello there", false));
        let long = "word ".repeat(5_000);
        let (kept, cut) = fit_to_budget(&long, 1_000);
        assert!(cut);
        assert!(crate::summary::processor::rough_token_count(&kept) <= 1_000);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_list_templates() {
        // This test requires the templates to be embedded/available
        // In a real test environment, you might want to mock the templates module

        // For now, just verify the function compiles and runs
        // You can expand this with more specific assertions
    }

    #[tokio::test]
    async fn test_validate_template_valid() {
        let valid_json = r#"
        {
            "name": "Test Template",
            "description": "A test template",
            "sections": [
                {
                    "title": "Summary",
                    "instruction": "Provide a summary",
                    "format": "paragraph"
                }
            ]
        }"#;

        // Mock app handle would be needed for actual testing
        // For now, test the validation logic directly
        let result = templates::validate_and_parse_template(valid_json);
        assert!(result.is_ok());
    }

    #[tokio::test]
    async fn test_validate_template_invalid() {
        let invalid_json = "invalid json";

        let result = templates::validate_and_parse_template(invalid_json);
        assert!(result.is_err());
    }
}
