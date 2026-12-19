//! Picks the meeting passages most relevant to a question.
//!
//! Keyword scoring (BM25) over word stems, so "pricing" also finds "price"
//! and "prices". The question is widened with related words, so "cost" also
//! finds "budget", "quote" or "fees": first from a built-in table of words
//! that go together in business meetings, then (in `mod.rs`) with terms the
//! AI model suggests. Related words count for less than the person's own
//! words. Recent meetings get a nudge when the question asks about "last
//! week", "latest", etc. Runs on-device, needs no embedding model, and is
//! fast enough for thousands of meetings.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

#[derive(Debug, Clone)]
pub struct MeetingInfo {
    pub id: String,
    pub title: String,
    /// RFC 3339 timestamp, as stored.
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PassageKind {
    Summary,
    Transcript,
}

#[derive(Debug, Clone)]
pub struct Passage {
    pub meeting_id: String,
    pub kind: PassageKind,
    /// Position within the meeting, to keep excerpts in spoken order.
    pub order: usize,
    pub text: String,
}

/// A transcript segment as stored in the database.
#[derive(Debug, Clone)]
pub struct Segment {
    pub meeting_id: String,
    pub text: String,
    pub speaker: Option<String>,
}

const WORDS_PER_PASSAGE: usize = 170;
const SUMMARY_MAX_WORDS: usize = 600;

const STOPWORDS: &[&str] = &[
    "the", "and", "for", "are", "but", "not", "you", "all", "any", "can", "had", "her", "was", "one",
    "our", "out", "has", "him", "his", "how", "its", "may", "new", "now", "old", "see", "two", "who",
    "did", "get", "got", "let", "say", "she", "too", "use", "that", "with", "have", "this", "will",
    "your", "from", "they", "know", "want", "been", "good", "much", "some", "time", "very", "when",
    "come", "here", "just", "like", "long", "make", "many", "more", "only", "over", "such", "take",
    "than", "them", "well", "were", "what", "which", "about", "would", "there", "their", "where",
    "could", "these", "those", "should", "into", "does", "doing", "meeting", "meetings", "call",
    "calls", "said", "tell", "talk", "talked", "discuss", "discussed", "mention", "mentioned",
    "anything", "something", "everything", "things", "thing", "yeah", "okay", "also", "then",
    "last", "week", "today", "yesterday", "latest", "recent", "recently", "month",
];

pub fn tokenize(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 3 && !STOPWORDS.contains(w))
        .map(|w| w.to_string())
        .collect()
}

/// Reduce a word to a rough stem so different forms of it match:
/// "pricing", "priced", "prices" and "price" all become "pric".
/// Not a full stemmer: it only needs to treat both sides the same way.
pub fn stem(word: &str) -> String {
    let w = word.to_lowercase();
    if w.chars().any(|c| !c.is_ascii_alphabetic()) || w.len() <= 3 {
        return w;
    }
    let mut s = w.clone();
    let strip = |s: &mut String, suffix: &str, replacement: &str| -> bool {
        if s.len() >= suffix.len() + 3 && s.ends_with(suffix) {
            s.truncate(s.len() - suffix.len());
            s.push_str(replacement);
            true
        } else {
            false
        }
    };
    if !strip(&mut s, "ies", "y") && !s.ends_with("ss") && !s.ends_with("us") && !s.ends_with("is") {
        if !strip(&mut s, "es", "e") {
            strip(&mut s, "s", "");
        }
    }
    let shortened = if s.ends_with("eed") { false } else { strip(&mut s, "ing", "") || strip(&mut s, "ed", "") };
    if shortened {
        // "planning" -> "plann" -> "plan"
        let bytes = s.as_bytes();
        let n = bytes.len();
        if n >= 4 && bytes[n - 1] == bytes[n - 2] && !b"aeioulsz".contains(&bytes[n - 1]) {
            s.truncate(n - 1);
        }
    }
    if s.len() > 3 && s.ends_with('e') {
        s.pop();
    }
    s
}

/// Stopword-free stems of a text, for scoring.
pub fn stems(text: &str) -> Vec<String> {
    tokenize(text).iter().map(|w| stem(w)).collect()
}

/// Words that tend to stand in for each other in business meetings. A
/// question with one of them also looks for the others.
const RELATED_WORDS: &[&[&str]] = &[
    &["cost", "price", "pricing", "budget", "spend", "expense", "fee", "quote", "invoice", "charge", "rate",
      "dollars", "money", "payment", "afford", "expensive", "cheap", "discount", "margin", "estimate"],
    &["revenue", "sales", "income", "arr", "mrr", "bookings", "earnings", "profit", "growth", "forecast"],
    &["deadline", "due", "timeline", "schedule", "eta", "delivery", "launch", "ship", "release", "milestone",
      "roadmap", "date", "delay", "late"],
    &["hire", "hiring", "recruit", "candidate", "headcount", "interview", "onboarding", "new hire"],
    &["bug", "issue", "defect", "error", "crash", "problem", "broken", "outage", "incident", "failure", "fix"],
    &["customer", "client", "account", "buyer", "prospect", "lead"],
    &["contract", "agreement", "terms", "legal", "signature", "nda", "renewal", "lawyer"],
    &["decide", "decision", "agreed", "agree", "approve", "approval", "conclusion", "choose", "chose", "settled",
      "consensus"],
    &["task", "todo", "action", "followup", "assignment", "owner", "deliverable", "assigned", "responsible"],
    &["risk", "concern", "blocker", "blocked", "worry", "worried", "danger", "threat"],
    &["competitor", "competition", "rival", "alternative", "versus", "compare", "comparison"],
    &["marketing", "campaign", "ads", "advertising", "promotion", "brand", "seo", "social media"],
    &["feedback", "review", "opinion", "complaint", "praise", "satisfaction", "survey", "nps"],
    &["vacation", "holiday", "leave", "pto", "absence"],
    &["goal", "objective", "target", "kpi", "okr", "metric", "quota"],
    &["security", "privacy", "compliance", "gdpr", "hipaa", "soc", "audit", "breach"],
    &["salary", "compensation", "raise", "bonus", "equity", "wage", "payroll"],
    &["investor", "funding", "valuation", "investment", "fundraise", "capital", "seed"],
    &["plan", "strategy", "proposal", "approach", "idea"],
    &["problem", "challenge", "difficulty", "struggle", "pain"],
    &["product", "feature", "functionality", "capability", "requirement", "spec"],
    &["partner", "partnership", "vendor", "supplier", "contractor", "agency"],
    &["inventory", "stock", "supply", "shipment", "warehouse"],
    &["cancel", "cancellation", "churn", "refund", "unsubscribe", "quit"],
];

fn related_index() -> &'static HashMap<String, Vec<String>> {
    static INDEX: OnceLock<HashMap<String, Vec<String>>> = OnceLock::new();
    INDEX.get_or_init(|| {
        let mut index: HashMap<String, Vec<String>> = HashMap::new();
        for group in RELATED_WORDS {
            // Multi-word entries ("time off") add each word's stem.
            let mut stems: Vec<String> = Vec::new();
            for s in group.iter().flat_map(|w| self::stems(w)) {
                if !stems.contains(&s) {
                    stems.push(s);
                }
            }
            for s in &stems {
                let entry = index.entry(s.clone()).or_default();
                for other in &stems {
                    if other != s && !entry.contains(other) {
                        entry.push(other.clone());
                    }
                }
            }
        }
        index
    })
}

/// A word to look for, and how much a match counts.
#[derive(Debug, Clone, PartialEq)]
pub struct QueryTerm {
    pub stem: String,
    pub weight: f64,
}

const RELATED_WEIGHT: f64 = 0.55;
const SUGGESTED_WEIGHT: f64 = 0.5;

/// The stems to search for: the question's own words at full weight, words
/// from the built-in related-word table, and `suggested` words (from the AI
/// model) at reduced weight.
pub fn query_terms(question: &str, suggested: &[String]) -> Vec<QueryTerm> {
    let mut weights: Vec<(String, f64)> = Vec::new();
    let mut add = |stem: String, weight: f64| {
        if let Some(existing) = weights.iter_mut().find(|(s, _)| *s == stem) {
            existing.1 = existing.1.max(weight);
        } else {
            weights.push((stem, weight));
        }
    };
    let own = stems(question);
    for s in &own {
        add(s.clone(), 1.0);
    }
    for s in &own {
        if let Some(related) = related_index().get(s) {
            for r in related {
                add(r.clone(), RELATED_WEIGHT);
            }
        }
    }
    for phrase in suggested {
        for s in stems(phrase) {
            add(s, SUGGESTED_WEIGHT);
        }
    }
    weights.into_iter().map(|(stem, weight)| QueryTerm { stem, weight }).collect()
}

fn speaker_label(speaker: Option<&str>) -> Option<&'static str> {
    match speaker {
        Some("mic") => Some("Me"),
        Some("system") => Some("Others"),
        _ => None,
    }
}

/// Group transcript segments into passages of roughly equal length,
/// keeping speaker labels so the model can tell who said what.
pub fn build_transcript_passages(segments: &[Segment]) -> Vec<Passage> {
    let mut passages = Vec::new();
    let mut current_meeting: Option<&str> = None;
    let mut buffer = String::new();
    let mut words = 0usize;
    let mut order = 0usize;
    let mut last_label: Option<&str> = None;

    let flush = |meeting: Option<&str>, buffer: &mut String, words: &mut usize, order: &mut usize, passages: &mut Vec<Passage>| {
        if let Some(meeting_id) = meeting {
            if !buffer.trim().is_empty() {
                passages.push(Passage {
                    meeting_id: meeting_id.to_string(),
                    kind: PassageKind::Transcript,
                    order: *order,
                    text: buffer.trim().to_string(),
                });
                *order += 1;
            }
        }
        buffer.clear();
        *words = 0;
    };

    for segment in segments {
        let text = segment.text.trim();
        if text.is_empty() {
            continue;
        }
        if current_meeting != Some(segment.meeting_id.as_str()) {
            flush(current_meeting, &mut buffer, &mut words, &mut order, &mut passages);
            current_meeting = Some(segment.meeting_id.as_str());
            order = 0;
            last_label = None;
        }
        let label = speaker_label(segment.speaker.as_deref());
        if label.is_some() && label != last_label {
            if !buffer.is_empty() {
                buffer.push('\n');
            }
            buffer.push_str(&format!("{}: ", label.unwrap()));
            last_label = label;
        } else if !buffer.is_empty() {
            buffer.push(' ');
        }
        buffer.push_str(text);
        words += text.split_whitespace().count();
        if words >= WORDS_PER_PASSAGE {
            flush(current_meeting, &mut buffer, &mut words, &mut order, &mut passages);
            last_label = None;
        }
    }
    flush(current_meeting, &mut buffer, &mut words, &mut order, &mut passages);
    passages
}

pub fn summary_passage(meeting_id: &str, markdown: &str) -> Option<Passage> {
    let words: Vec<&str> = markdown.split_whitespace().collect();
    if words.is_empty() {
        return None;
    }
    let mut text = words[..words.len().min(SUMMARY_MAX_WORDS)].join(" ");
    if words.len() > SUMMARY_MAX_WORDS {
        text.push_str(" …");
    }
    Some(Passage { meeting_id: meeting_id.to_string(), kind: PassageKind::Summary, order: 0, text })
}

fn asks_about_recent(question: &str) -> bool {
    let q = question.to_lowercase();
    [
        "last meeting", "last call", "last week", "latest", "recent", "today", "yesterday",
        "this week", "previous meeting", "previous call",
    ]
    .iter()
    .any(|k| q.contains(k))
}

/// Score every passage against the question's search terms (see
/// [`query_terms`]). Higher is better.
pub fn score_passages(question: &str, query: &[QueryTerm], passages: &[Passage], meetings: &[MeetingInfo]) -> Vec<f64> {
    let terms: HashMap<&str, f64> = query.iter().map(|t| (t.stem.as_str(), t.weight)).collect();
    let docs: Vec<Vec<String>> = passages.iter().map(|p| stems(&p.text)).collect();
    let n = docs.len().max(1) as f64;
    let avg_len = docs.iter().map(|d| d.len()).sum::<usize>() as f64 / n;

    let mut doc_freq: HashMap<&str, usize> = HashMap::new();
    for doc in &docs {
        let unique: HashSet<&str> = doc.iter().map(|s| s.as_str()).collect();
        for term in unique {
            if terms.contains_key(term) {
                *doc_freq.entry(term).or_default() += 1;
            }
        }
    }

    // Rank meetings newest first for the recency nudge.
    let mut by_date: Vec<&MeetingInfo> = meetings.iter().collect();
    by_date.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let recency_rank: HashMap<&str, usize> =
        by_date.iter().enumerate().map(|(i, m)| (m.id.as_str(), i)).collect();
    let recent = asks_about_recent(question);
    let title_terms: HashMap<&str, HashSet<String>> = meetings
        .iter()
        .map(|m| (m.id.as_str(), stems(&m.title).into_iter().collect()))
        .collect();

    const K1: f64 = 1.2;
    const B: f64 = 0.75;
    passages
        .iter()
        .zip(docs.iter())
        .map(|(passage, doc)| {
            let mut score = 0.0;
            let len = doc.len() as f64;
            for (term, weight) in &terms {
                let tf = doc.iter().filter(|w| w.as_str() == *term).count() as f64;
                if tf == 0.0 {
                    continue;
                }
                let df = *doc_freq.get(term).unwrap_or(&0) as f64;
                let idf = ((n - df + 0.5) / (df + 0.5) + 1.0).ln();
                score += weight * idf * (tf * (K1 + 1.0)) / (tf + K1 * (1.0 - B + B * len / avg_len.max(1.0)));
            }
            if let Some(title) = title_terms.get(passage.meeting_id.as_str()) {
                score += 1.5 * terms.iter().filter(|(t, _)| title.contains(**t)).map(|(_, w)| w).sum::<f64>();
            }
            if passage.kind == PassageKind::Summary {
                // Summaries are dense; prefer them slightly.
                score = score * 1.2 + 0.3;
            }
            if recent {
                let rank = *recency_rank.get(passage.meeting_id.as_str()).unwrap_or(&usize::MAX);
                score += match rank {
                    0 => 3.0,
                    1 => 1.5,
                    2 => 0.75,
                    _ => 0.0,
                };
            }
            score
        })
        .collect()
}

/// Newest meeting = 0. Used to fill spare room with recent meetings when a
/// question has few keyword matches ("summarize my week").
pub fn recency_ranks(passages: &[Passage], meetings: &[MeetingInfo]) -> Vec<usize> {
    let mut by_date: Vec<&MeetingInfo> = meetings.iter().collect();
    by_date.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let rank: HashMap<&str, usize> = by_date.iter().enumerate().map(|(i, m)| (m.id.as_str(), i)).collect();
    passages
        .iter()
        .map(|p| *rank.get(p.meeting_id.as_str()).unwrap_or(&usize::MAX))
        .collect()
}

/// Choose passages until the token budget is spent: best matches first,
/// then the newest meetings (summaries before transcripts). Returns indexes.
pub fn select_passages(
    passages: &[Passage],
    scores: &[f64],
    recency: &[usize],
    token_budget: usize,
    count_tokens: impl Fn(&str) -> usize,
) -> Vec<usize> {
    let mut ranked: Vec<usize> = (0..passages.len()).collect();
    ranked.sort_by(|&a, &b| {
        let positive = |i: usize| scores[i] > 0.0;
        positive(b)
            .cmp(&positive(a))
            .then_with(|| scores[b].partial_cmp(&scores[a]).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| recency[a].cmp(&recency[b]))
            .then_with(|| (passages[a].kind == PassageKind::Transcript).cmp(&(passages[b].kind == PassageKind::Transcript)))
            .then_with(|| passages[a].order.cmp(&passages[b].order))
    });
    let mut chosen = Vec::new();
    let mut used = 0usize;
    for index in ranked {
        let cost = count_tokens(&passages[index].text) + 20;
        if used + cost > token_budget {
            continue;
        }
        used += cost;
        chosen.push(index);
    }
    chosen
}

/// Meetings worth showing as sources: those whose excerpts matched the
/// question well. If nothing matched, the newest meetings that were used.
pub fn source_meetings(chosen: &[usize], passages: &[Passage], scores: &[f64], recency: &[usize], limit: usize) -> Vec<(String, usize)> {
    let top = chosen.iter().map(|&i| scores[i]).fold(0.0_f64, f64::max);
    let mut best: HashMap<&str, usize> = HashMap::new();
    for &i in chosen {
        let keep = if top > 0.0 { scores[i] > 0.0 && scores[i] >= top * 0.5 } else { true };
        if !keep {
            continue;
        }
        let entry = best.entry(passages[i].meeting_id.as_str()).or_insert(i);
        if scores[i] > scores[*entry] {
            *entry = i;
        }
    }
    let mut list: Vec<(String, usize)> = best.into_iter().map(|(id, i)| (id.to_string(), i)).collect();
    list.sort_by(|a, b| {
        scores[b.1]
            .partial_cmp(&scores[a.1])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| recency[a.1].cmp(&recency[b.1]))
    });
    list.truncate(limit);
    list
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(meeting: &str, text: &str, speaker: Option<&str>) -> Segment {
        Segment { meeting_id: meeting.into(), text: text.into(), speaker: speaker.map(Into::into) }
    }

    fn meeting(id: &str, title: &str, date: &str) -> MeetingInfo {
        MeetingInfo { id: id.into(), title: title.into(), created_at: date.into() }
    }

    #[test]
    fn passages_keep_meetings_apart_and_label_speakers() {
        let passages = build_transcript_passages(&[
            seg("a", "We agreed on the pricing.", Some("mic")),
            seg("a", "Sounds good to me.", Some("system")),
            seg("b", "Different meeting here.", None),
        ]);
        assert_eq!(passages.len(), 2);
        assert_eq!(passages[0].meeting_id, "a");
        assert_eq!(passages[0].text, "Me: We agreed on the pricing.\nOthers: Sounds good to me.");
        assert_eq!(passages[1].meeting_id, "b");
    }

    #[test]
    fn keyword_match_wins() {
        let meetings = vec![meeting("a", "Weekly sync", "2026-12-01T10:00:00Z"), meeting("b", "Design review", "2026-12-02T10:00:00Z")];
        let passages = build_transcript_passages(&[
            seg("a", "We decided the pricing will be forty nine dollars per seat.", None),
            seg("b", "The new logo colors look great, ship the mockups.", None),
        ]);
        let question = "What did we decide about pricing?";
        let scores = score_passages(question, &query_terms(question, &[]), &passages, &meetings);
        assert!(scores[0] > scores[1]);
        let recency = recency_ranks(&passages, &meetings);
        let chosen = select_passages(&passages, &scores, &recency, 10_000, |t| t.len() / 4);
        assert_eq!(chosen[0], 0);
        // Only the pricing meeting is a source.
        let sources = source_meetings(&chosen, &passages, &scores, &recency, 5);
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].0, "a");
        // "last" in "when did we last talk" is not "my last meeting".
        let question = "When did we last talk about pricing?";
        let scores = score_passages(question, &query_terms(question, &[]), &passages, &meetings);
        assert!(scores[1] <= 0.0);
    }

    #[test]
    fn recent_questions_prefer_the_latest_meeting() {
        let meetings = vec![meeting("old", "Kickoff", "2026-11-01T10:00:00Z"), meeting("new", "Status", "2026-12-10T10:00:00Z")];
        let passages = vec![
            summary_passage("old", "Kickoff notes").unwrap(),
            summary_passage("new", "Status notes").unwrap(),
        ];
        let question = "What happened in my last meeting?";
        let scores = score_passages(question, &query_terms(question, &[]), &passages, &meetings);
        assert!(scores[1] > scores[0]);
    }

    #[test]
    fn word_forms_match() {
        assert_eq!(stem("pricing"), stem("price"));
        assert_eq!(stem("prices"), stem("priced"));
        assert_eq!(stem("planning"), stem("plan"));
        assert_eq!(stem("planned"), stem("plans"));
        assert_eq!(stem("companies"), stem("company"));
        assert_eq!(stem("costs"), "cost");
        assert_eq!(stem("business"), "business");
        assert_eq!(stem("status"), "status");
        assert_eq!(stem("need"), "need");
        assert_eq!(stem("q3"), "q3");
    }

    #[test]
    fn cost_finds_pricing() {
        let meetings = vec![meeting("a", "Weekly sync", "2026-12-01T10:00:00Z"), meeting("b", "Design review", "2026-12-02T10:00:00Z")];
        let passages = build_transcript_passages(&[
            seg("a", "The vendor quoted us a price of twelve thousand for the pilot.", None),
            seg("b", "The new logo colors look great, ship the mockups.", None),
        ]);
        let question = "How much will it cost?";
        let scores = score_passages(question, &query_terms(question, &[]), &passages, &meetings);
        assert!(scores[0] > 0.0);
        assert!(scores[0] > scores[1]);
    }

    #[test]
    fn own_words_outrank_related_words() {
        let meetings = vec![meeting("a", "One", "2026-12-01T10:00:00Z"), meeting("b", "Two", "2026-12-02T10:00:00Z")];
        let passages = build_transcript_passages(&[
            seg("a", "We need to review the budget for the event.", None),
            seg("b", "The total cost of the event came in lower.", None),
        ]);
        let question = "What did the event cost?";
        let scores = score_passages(question, &query_terms(question, &[]), &passages, &meetings);
        assert!(scores[1] > scores[0]);
        assert!(scores[0] > 0.0);
    }

    #[test]
    fn suggested_terms_widen_the_search() {
        let meetings = vec![meeting("a", "One", "2026-12-01T10:00:00Z"), meeting("b", "Two", "2026-12-02T10:00:00Z")];
        let passages = build_transcript_passages(&[
            seg("a", "Sarah will start as our new designer in January.", None),
            seg("b", "The logo colors look great.", None),
        ]);
        let question = "Who joined the team?";
        let plain = score_passages(question, &query_terms(question, &[]), &passages, &meetings);
        assert_eq!(plain[0], 0.0);
        let suggested = vec!["new hire".to_string(), "designer".to_string(), "start date".to_string()];
        let widened = score_passages(question, &query_terms(question, &suggested), &passages, &meetings);
        assert!(widened[0] > widened[1]);
    }

    #[test]
    fn budget_is_respected() {
        let passages: Vec<Passage> = (0..10)
            .map(|i| Passage { meeting_id: "a".into(), kind: PassageKind::Transcript, order: i, text: "pricing ".repeat(100) })
            .collect();
        let scores = vec![1.0; 10];
        let recency = vec![0; 10];
        let chosen = select_passages(&passages, &scores, &recency, 500, |t| t.len() / 4);
        assert_eq!(chosen.len(), 2); // 220 tokens each
    }
}
