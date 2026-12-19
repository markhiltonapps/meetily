//! The corner card: "Looks like a call started" (record it?) and, during a
//! recording, "Looks like the call ended" (stop and summarize?).
//!
//! It is a small window of its own in the bottom-right corner of the screen,
//! kept above other windows. That way it shows whether the main window is in
//! front, minimised or hidden in the tray, and it appears without taking focus
//! away from the call app (Windows won't let a background app bring its main
//! window to the front, which is why asking inside the main window failed).

use std::sync::Mutex;

use log::{info, warn};
use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, Monitor, PhysicalPosition, Runtime, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use super::CallDetectedPayload;

pub const PROMPT_LABEL: &str = "call-prompt";
/// Sent to the main window when the person chooses to record.
pub const RECORD_EVENT: &str = "call-prompt-record";
/// Sent to the card when a different call is detected while it is open.
const UPDATE_EVENT: &str = "call-prompt-update";
/// Sent to the main window when the card cannot be opened, so it asks instead.
const FALLBACK_EVENT: &str = "call-detected";

const WIDTH: f64 = 420.0;
const HEIGHT: f64 = 200.0;
/// Gap between the card and the screen edge (or taskbar), in logical pixels.
const MARGIN: f64 = 16.0;

/// What the card is asking.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PromptKind {
    /// A call started: record it?
    Started,
    /// The call ended during a recording: stop and summarize?
    Ended,
}

/// The card's question, as the card page reads it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPrompt {
    pub kind: PromptKind,
    pub app_id: String,
    pub app_name: String,
}

static PENDING: Mutex<Option<PendingPrompt>> = Mutex::new(None);

fn set_pending(prompt: Option<PendingPrompt>) {
    *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = prompt;
}

fn pending() -> Option<PendingPrompt> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// What the card is asking right now, if it is open.
pub fn open_kind() -> Option<PromptKind> {
    pending().map(|p| p.kind)
}

/// Ask whether to record `call`.
pub fn show<R: Runtime>(app: &AppHandle<R>, call: CallDetectedPayload) {
    let prompt = PendingPrompt { kind: PromptKind::Started, app_id: call.app_id.clone(), app_name: call.app_name.clone() };
    if !open_card(app, prompt) {
        crate::tray::focus_main_window(app);
        let _ = app.emit_to("main", FALLBACK_EVENT, &call);
    }
}

/// Offer to stop the recording because `call` ended.
pub fn show_call_ended<R: Runtime>(app: &AppHandle<R>, call: CallDetectedPayload) {
    let prompt = PendingPrompt { kind: PromptKind::Ended, app_id: call.app_id, app_name: call.app_name };
    if !open_card(app, prompt) {
        // Nothing to fall back to: the recording simply carries on.
        set_pending(None);
    }
}

/// Show the card with `prompt`. False when the card window can't be opened.
fn open_card<R: Runtime>(app: &AppHandle<R>, prompt: PendingPrompt) -> bool {
    set_pending(Some(prompt.clone()));

    if let Some(window) = app.get_webview_window(PROMPT_LABEL) {
        let _ = app.emit_to(PROMPT_LABEL, UPDATE_EVENT, &prompt);
        if let Some(position) = corner_position(app) {
            let _ = window.set_position(position);
        }
        if let Err(e) = window.show() {
            warn!("Could not show the call prompt: {}", e);
        }
        return true;
    }

    match build(app) {
        Ok(_) => {
            info!("Showing the call prompt ({:?})", prompt.kind);
            true
        }
        Err(e) => {
            warn!("Could not open the call prompt window: {}", e);
            false
        }
    }
}

fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
    let mut builder = WebviewWindowBuilder::new(app, PROMPT_LABEL, WebviewUrl::App("call-prompt".into()))
        .title(crate::branding::PRODUCT_NAME)
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false);

    if let Some(monitor) = target_monitor(app) {
        let scale = monitor.scale_factor();
        let area = monitor.work_area();
        let x = (area.position.x as f64 + area.size.width as f64) / scale - WIDTH - MARGIN;
        let y = (area.position.y as f64 + area.size.height as f64) / scale - HEIGHT - MARGIN;
        builder = builder.position(x, y);
    }

    builder.build()
}

fn target_monitor<R: Runtime>(app: &AppHandle<R>) -> Option<Monitor> {
    app.primary_monitor().ok().flatten().or_else(|| {
        app.get_webview_window("main")
            .and_then(|w| w.current_monitor().ok().flatten())
    })
}

fn corner_position<R: Runtime>(app: &AppHandle<R>) -> Option<PhysicalPosition<i32>> {
    let monitor = target_monitor(app)?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let width = (WIDTH + MARGIN) * scale;
    let height = (HEIGHT + MARGIN) * scale;
    Some(PhysicalPosition::new(
        area.position.x + area.size.width as i32 - width.round() as i32,
        area.position.y + area.size.height as i32 - height.round() as i32,
    ))
}

/// Close the card without an answer (the call ended, or recording started or stopped).
pub fn close<R: Runtime>(app: &AppHandle<R>) {
    set_pending(None);
    if let Some(window) = app.get_webview_window(PROMPT_LABEL) {
        if let Err(e) = window.close() {
            warn!("Could not close the call prompt: {}", e);
        }
    }
}

/// Close a "call started" card about the app that stopped using the mic.
pub fn close_start_prompt_for<R: Runtime>(app: &AppHandle<R>, app_id: &str) {
    if pending().map(|p| p.kind == PromptKind::Started && p.app_id == app_id).unwrap_or(false) {
        close(app);
    }
}

/// The question the card is asking, for the card itself.
#[tauri::command]
pub fn get_pending_call() -> Option<PendingPrompt> {
    pending()
}

/// The person's answer: `record`, `dismiss` or `ignore` (never ask for this
/// app) to "call started"; `stop` or `dismiss` (keep recording) to "call ended".
#[tauri::command]
pub async fn call_prompt_respond<R: Runtime>(app: AppHandle<R>, action: String) -> Result<(), String> {
    let call = pending();
    close(&app);
    match action.as_str() {
        "record" => {
            // The person just clicked the card, so the app may come to the front now.
            crate::tray::focus_main_window(&app);
            app.emit_to("main", RECORD_EVENT, ()).map_err(|e| e.to_string())?;
        }
        "stop" => {
            // Stopping saves the meeting and, if turned on, writes the summary.
            if crate::audio::recording_commands::is_recording().await {
                crate::tray::stop_recording(&app);
            }
        }
        "ignore" => {
            if let Some(call) = call {
                super::ignore_call_app(app.clone(), call.app_id, call.app_name).await?;
            }
        }
        "dismiss" => {}
        other => return Err(format!("Unknown answer: {other}")),
    }
    Ok(())
}
