//! "Ask your meetings": answer questions from recorded transcripts and
//! summaries, using whichever summary model the user configured (the
//! built-in on-device model by default, so this costs nothing to run).

pub mod retrieval;

use crate::database::repositories::setting::SettingsRepository;
use crate::state::AppState;
use crate::summary::llm_client::{generate_summary, LLMProvider};
use crate::summary::processor::{clean_llm_markdown_detailed, rough_token_count};
use log::{error, info, warn};
use retrieval::{MeetingInfo, Passage, PassageKind, Segment};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::HashMap;
use tauri::{AppHandle, Manager, Runtime};

#[derive(Debug, Clone, Deserialize)]
pub struct ChatTurn {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AskSource {
    pub meeting_id: String,
    pub title: String,
    pub created_at: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AskResponse {
    pub answer: String,
    pub sources: Vec<AskSource>,
    /// Related words the AI model suggested and the search also looked for.
    pub related_terms: Vec<String>,
}

struct ModelChoice {
    provider: LLMProvider,
    model: String,
    api_key: String,
    ollama_endpoint: Option<String>,
    custom_endpoint: Option<String>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    top_p: Option<f32>,
}

async fn resolve_model(pool: &SqlitePool) -> Result<ModelChoice, String> {
    let config = SettingsRepository::get_model_config(pool)
        .await
        .map_err(|e| format!("Could not read your model settings: {}", e))?
        .ok_or_else(|| "Choose a summary model in Settings → Summary first.".to_string())?;
    let provider = LLMProvider::from_str(&config.provider)?;

    let mut choice = ModelChoice {
        provider: provider.clone(),
        model: config.model.clone(),
        api_key: String::new(),
        ollama_endpoint: None,
        custom_endpoint: None,
        max_tokens: None,
        temperature: None,
        top_p: None,
    };
    match provider {
        LLMProvider::BuiltInAI => {}
        LLMProvider::Ollama => choice.ollama_endpoint = config.ollama_endpoint.clone(),
        LLMProvider::CustomOpenAI => {
            let custom = SettingsRepository::get_custom_openai_config(pool)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "Your custom AI endpoint isn't set up. Check Settings → Summary.".to_string())?;
            choice.model = custom.model.clone();
            choice.custom_endpoint = Some(custom.endpoint);
            choice.api_key = custom.api_key.unwrap_or_default();
            choice.max_tokens = custom.max_tokens.map(|t| t as u32);
            choice.temperature = custom.temperature;
            choice.top_p = custom.top_p;
        }
        _ => {
            choice.api_key = SettingsRepository::get_api_key(pool, &config.provider)
                .await
                .map_err(|e| e.to_string())?
                .filter(|k| !k.is_empty())
                .ok_or_else(|| format!("Add your {} API key in Settings → Summary first.", config.provider))?;
        }
    }
    Ok(choice)
}

/// Send one prompt to a resolved model and return its cleaned Markdown reply.
async fn run_model<R: Runtime>(
    app: &AppHandle<R>,
    model: &ModelChoice,
    system_prompt: &str,
    user_prompt: &str,
) -> Result<String, String> {
    let app_data_dir = app.path().app_data_dir().ok();
    let client = reqwest::Client::new();
    let completion = generate_summary(
        &client,
        &model.provider,
        &model.model,
        &model.api_key,
        system_prompt,
        user_prompt,
        model.ollama_endpoint.as_deref(),
        model.custom_endpoint.as_deref(),
        model.max_tokens,
        model.temperature,
        model.top_p,
        app_data_dir.as_ref(),
        None,
    )
    .await?;
    Ok(clean_llm_markdown_detailed(&completion.content).markdown)
}

/// The provider the person chose for summaries, used to size prompts.
pub(crate) async fn configured_provider(pool: &SqlitePool) -> Result<LLMProvider, String> {
    Ok(resolve_model(pool).await?.provider)
}

/// Run a short prompt on whichever summary model the user configured.
/// Used for small jobs such as suggesting a meeting title.
pub(crate) async fn complete_with_configured_model<R: Runtime>(
    app: &AppHandle<R>,
    pool: &SqlitePool,
    system_prompt: &str,
    user_prompt: &str,
) -> Result<String, String> {
    let model = resolve_model(pool).await?;
    run_model(app, &model, system_prompt, user_prompt).await
}

/// How much meeting text to hand the model. On-device models read slowly on
/// a CPU, so they get less; cloud models get more.
pub(crate) fn context_budget(provider: &LLMProvider) -> usize {
    match provider {
        LLMProvider::BuiltInAI => 5_000,
        LLMProvider::Ollama => 6_000,
        _ => 30_000,
    }
}

fn format_date(rfc3339: &str) -> String {
    chrono::DateTime::parse_from_rfc3339(rfc3339)
        .map(|d| d.with_timezone(&chrono::Local).format("%a %b %-d, %Y").to_string())
        .unwrap_or_else(|_| rfc3339.chars().take(10).collect())
}

async fn load_meetings(pool: &SqlitePool, only: Option<&str>) -> Result<Vec<MeetingInfo>, sqlx::Error> {
    let rows: Vec<(String, String, String)> = match only {
        Some(id) => {
            sqlx::query_as("SELECT id, title, created_at FROM meetings WHERE id = ?")
                .bind(id)
                .fetch_all(pool)
                .await?
        }
        None => {
            sqlx::query_as("SELECT id, title, created_at FROM meetings ORDER BY created_at DESC")
                .fetch_all(pool)
                .await?
        }
    };
    Ok(rows
        .into_iter()
        .map(|(id, title, created_at)| MeetingInfo { id, title, created_at })
        .collect())
}

async fn load_passages(pool: &SqlitePool, meetings: &[MeetingInfo]) -> Result<Vec<Passage>, sqlx::Error> {
    let wanted: std::collections::HashSet<&str> = meetings.iter().map(|m| m.id.as_str()).collect();

    let rows: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT meeting_id, transcript, speaker FROM transcripts
         ORDER BY meeting_id, COALESCE(audio_start_time, 0), timestamp",
    )
    .fetch_all(pool)
    .await?;
    let segments: Vec<Segment> = rows
        .into_iter()
        .filter(|(meeting_id, _, _)| wanted.contains(meeting_id.as_str()))
        .map(|(meeting_id, text, speaker)| Segment { meeting_id, text, speaker })
        .collect();
    let mut passages = retrieval::build_transcript_passages(&segments);

    let summaries: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT meeting_id, result FROM summary_processes WHERE status = 'completed'")
            .fetch_all(pool)
            .await?;
    for (meeting_id, result) in summaries {
        if !wanted.contains(meeting_id.as_str()) {
            continue;
        }
        let markdown = result
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
            .and_then(|json| json.get("markdown").and_then(|m| m.as_str()).map(str::to_string));
        if let Some(passage) = markdown.and_then(|md| retrieval::summary_passage(&meeting_id, &md)) {
            passages.push(passage);
        }
    }
    Ok(passages)
}

fn snippet(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 220 {
        flat.chars().take(220).collect::<String>() + "…"
    } else {
        flat
    }
}

const EXPAND_PROMPT: &str = "You help search a person's recorded meeting transcripts and notes. \
Given their question, list words and short phrases that people would likely say out loud in a meeting about that topic: \
synonyms, related terms and specific examples (for a question about cost: price, pricing, budget, quote, fees, dollars). \
Reply with one line of comma-separated keywords only, at most 20. No explanations, no numbering.";

/// Pull the keywords out of the model's reply, however it formatted them.
fn parse_search_terms(reply: &str) -> Vec<String> {
    let mut terms: Vec<String> = Vec::new();
    for raw in reply.split(|c| c == ',' || c == '\n' || c == ';') {
        // "Keywords: price" -> "price"
        let raw = raw.rsplit(':').next().unwrap_or(raw);
        let mut term = raw.trim().trim_start_matches(|c: char| c == '-' || c == '*' || c == '•').trim();
        // A list number such as "2." or "1)", but not "3d printing".
        let digits = term.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits > 0 && matches!(term[digits..].chars().next(), Some('.') | Some(')')) {
            term = term[digits + 1..].trim();
        }
        let term = term
            .trim_matches(|c: char| c == '"' || c == '\'' || c == '`' || c == '.')
            .trim()
            .to_lowercase();
        if term.is_empty() || term.chars().count() > 40 || terms.contains(&term) {
            continue;
        }
        terms.push(term);
        if terms.len() >= 20 {
            break;
        }
    }
    terms
}

/// Ask the model which words would come up in meetings about the question,
/// so "what did it cost" also finds "the quote was $12k". Gives up quietly
/// (the search still has stems and the related-word table) on error or when
/// the model is slow.
async fn suggest_search_terms<R: Runtime>(
    app: &AppHandle<R>,
    model: &ModelChoice,
    question: &str,
    previous_question: Option<&str>,
) -> Vec<String> {
    let mut prompt = String::new();
    if let Some(previous) = previous_question {
        let previous: String = previous.chars().take(300).collect();
        prompt.push_str(&format!("Their previous question (for context): {}\n", previous));
    }
    prompt.push_str(&format!("Question: {}", question));
    let limit = match model.provider {
        LLMProvider::BuiltInAI | LLMProvider::Ollama => std::time::Duration::from_secs(25),
        _ => std::time::Duration::from_secs(10),
    };
    match tokio::time::timeout(limit, run_model(app, model, EXPAND_PROMPT, &prompt)).await {
        Ok(Ok(reply)) => parse_search_terms(&reply),
        Ok(Err(e)) => {
            warn!("Ask: could not get related search terms: {}", e);
            Vec::new()
        }
        Err(_) => {
            warn!("Ask: related search terms took too long, searching without them");
            Vec::new()
        }
    }
}

/// On-device models are slow, so they only widen the search when the
/// question's own words (and the related-word table) found little.
const STRONG_MATCH: f64 = 3.0;

const SYSTEM_PROMPT: &str = "You are a helpful assistant that answers questions about the user's recorded meetings. \
Use only the meeting notes and transcript excerpts provided. \
When you use information from a meeting, mention the meeting's title or date. \
\"Me\" is the user; \"Others\" are the other people on the call. \
If the excerpts don't contain the answer, say you couldn't find it in the recorded meetings — never make things up. \
Answer in the language of the question. Be concise and use short bullet lists when they help.";

/// Answer a question about all meetings, or about one meeting when
/// `meeting_id` is given.
#[tauri::command]
pub async fn ask_meetings<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    question: String,
    meeting_id: Option<String>,
    history: Option<Vec<ChatTurn>>,
) -> Result<AskResponse, String> {
    let question = question.trim().to_string();
    if question.is_empty() {
        return Err("Type a question first.".to_string());
    }
    let pool = state.db_manager.pool().clone();

    let meetings = load_meetings(&pool, meeting_id.as_deref())
        .await
        .map_err(|e| format!("Could not read your meetings: {}", e))?;
    if meetings.is_empty() {
        return Ok(AskResponse {
            answer: if meeting_id.is_some() {
                "I couldn't find that meeting.".to_string()
            } else {
                "You don't have any recorded meetings yet. Record or import one, then ask me about it.".to_string()
            },
            sources: Vec::new(),
            related_terms: Vec::new(),
        });
    }

    let model = resolve_model(&pool).await?;
    let passages = load_passages(&pool, &meetings)
        .await
        .map_err(|e| format!("Could not read your transcripts: {}", e))?;
    if passages.is_empty() {
        return Ok(AskResponse {
            answer: "Your meetings don't have any transcript text yet, so there's nothing to search.".to_string(),
            sources: Vec::new(),
            related_terms: Vec::new(),
        });
    }

    let budget = context_budget(&model.provider);
    let history = history.unwrap_or_default();
    let previous_question = history.iter().rev().find(|turn| turn.role == "user").map(|turn| turn.content.as_str());
    let recency = retrieval::recency_ranks(&passages, &meetings);
    let total_tokens: usize = passages.iter().map(|p| rough_token_count(&p.text) + 20).sum();
    let whole_meeting_fits = meeting_id.is_some() && total_tokens <= budget;

    // Search with the question's own words and related words first, then
    // widen with terms from the AI model when that is worth the wait.
    let mut scores = retrieval::score_passages(&question, &retrieval::query_terms(&question, &[]), &passages, &meetings);
    let mut related_terms = Vec::new();
    if !whole_meeting_fits {
        let best = scores.iter().copied().fold(0.0_f64, f64::max);
        let worth_it = !matches!(model.provider, LLMProvider::BuiltInAI) || best < STRONG_MATCH;
        if worth_it {
            related_terms = suggest_search_terms(&app, &model, &question, previous_question).await;
            if !related_terms.is_empty() {
                let query = retrieval::query_terms(&question, &related_terms);
                scores = retrieval::score_passages(&question, &query, &passages, &meetings);
            }
        }
    }

    let chosen: Vec<usize> = if whole_meeting_fits {
        // A single meeting that fits: give the model all of it.
        (0..passages.len()).collect()
    } else {
        retrieval::select_passages(&passages, &scores, &recency, budget, rough_token_count)
    };

    // Lay out the excerpts meeting by meeting, newest meeting first,
    // with the summary before the transcript in spoken order.
    let meeting_by_id: HashMap<&str, &MeetingInfo> = meetings.iter().map(|m| (m.id.as_str(), m)).collect();
    let mut grouped: HashMap<&str, Vec<&Passage>> = HashMap::new();
    for &index in &chosen {
        grouped.entry(passages[index].meeting_id.as_str()).or_default().push(&passages[index]);
    }
    let mut meeting_order: Vec<&str> = grouped.keys().copied().collect();
    meeting_order.sort_by(|a, b| {
        let da = meeting_by_id.get(a).map(|m| m.created_at.as_str()).unwrap_or("");
        let db = meeting_by_id.get(b).map(|m| m.created_at.as_str()).unwrap_or("");
        db.cmp(da)
    });

    let mut context = String::new();
    for meeting in &meeting_order {
        let Some(info) = meeting_by_id.get(meeting) else { continue };
        context.push_str(&format!("### Meeting: \"{}\" — {}\n", info.title, format_date(&info.created_at)));
        let mut items = grouped.remove(meeting).unwrap_or_default();
        items.sort_by_key(|p| (p.kind == PassageKind::Transcript, p.order));
        for passage in items {
            let label = match passage.kind {
                PassageKind::Summary => "Notes",
                PassageKind::Transcript => "Transcript excerpt",
            };
            context.push_str(&format!("{}:\n{}\n\n", label, passage.text));
        }
    }

    // A short index of meetings helps with "how many" / "when" questions.
    let index: String = meetings
        .iter()
        .take(40)
        .map(|m| format!("- \"{}\" — {}", m.title, format_date(&m.created_at)))
        .collect::<Vec<_>>()
        .join("\n");

    let earlier: String = history
        .into_iter()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|turn| {
            let who = if turn.role == "user" { "User" } else { "Assistant" };
            let text: String = turn.content.chars().take(800).collect();
            format!("{}: {}", who, text)
        })
        .collect::<Vec<_>>()
        .join("\n");

    let today = chrono::Local::now().format("%A, %B %-d, %Y");
    let mut user_prompt = format!("Today is {}.\n\n", today);
    if meeting_id.is_none() {
        user_prompt.push_str(&format!("Recorded meetings (newest first):\n{}\n\n", index));
    }
    user_prompt.push_str(&format!("Meeting notes and excerpts:\n\n{}", context));
    if !earlier.is_empty() {
        user_prompt.push_str(&format!("Earlier in this conversation:\n{}\n\n", earlier));
    }
    user_prompt.push_str(&format!("Question: {}", question));

    info!(
        "Ask: {} passages from {} meetings (~{} tokens, {} related terms) using {:?}",
        chosen.len(),
        meeting_order.len(),
        rough_token_count(&user_prompt),
        related_terms.len(),
        model.provider
    );

    let answer = run_model(&app, &model, SYSTEM_PROMPT, &user_prompt).await.map_err(|e| {
        error!("Ask failed: {}", e);
        format!("The AI model couldn't answer: {}", e)
    })?;
    if answer.trim().is_empty() {
        return Err("The AI model returned an empty answer. Try rephrasing your question.".to_string());
    }

    // Sources: the meetings the answer most likely came from.
    let sources = retrieval::source_meetings(&chosen, &passages, &scores, &recency, 5)
        .into_iter()
        .filter_map(|(id, index)| {
            meeting_by_id.get(id.as_str()).map(|info| AskSource {
                meeting_id: info.id.clone(),
                title: info.title.clone(),
                created_at: info.created_at.clone(),
                snippet: snippet(&passages[index].text),
            })
        })
        .collect();

    Ok(AskResponse { answer, sources, related_terms })
}

#[cfg(test)]
mod tests {
    use super::parse_search_terms;

    #[test]
    fn search_terms_are_parsed_from_loose_replies() {
        assert_eq!(parse_search_terms("price, pricing, Budget, quote"), vec!["price", "pricing", "budget", "quote"]);
        assert_eq!(
            parse_search_terms("Keywords: price, \"fees\"\n- invoice\n2. dollars."),
            vec!["price", "fees", "invoice", "dollars"]
        );
        assert_eq!(parse_search_terms("1) 3d printing, 2. quote"), vec!["3d printing", "quote"]);
        assert!(parse_search_terms("").is_empty());
    }
}
