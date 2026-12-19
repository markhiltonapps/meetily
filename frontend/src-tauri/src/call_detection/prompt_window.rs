//! The "Looks like a call started" card.
//!
//! It is a small window of its own in the bottom-right corner of the screen,
//! kept above other windows. That way it shows whether the main window is in
//! front, minimised or hidden in the tray, and it appears without taking focus
//! away from the call app (Windows won't let a background app bring its main
//! window to the front, which is why asking inside the main window failed).

use std::sync::Mutex;

use log::{info, warn};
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

static PENDING: Mutex<Option<CallDetectedPayload>> = Mutex::new(None);

fn set_pending(call: Option<CallDetectedPayload>) {
    *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = call;
}

fn pending() -> Option<CallDetectedPayload> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Whether the card is currently asking about a call.
pub fn is_open() -> bool {
    pending().is_some()
}

/// Ask whether to record `call`.
pub fn show<R: Runtime>(app: &AppHandle<R>, call: CallDetectedPayload) {
    set_pending(Some(call.clone()));

    if let Some(window) = app.get_webview_window(PROMPT_LABEL) {
        let _ = app.emit_to(PROMPT_LABEL, UPDATE_EVENT, &call);
        if let Some(position) = corner_position(app) {
            let _ = window.set_position(position);
        }
        if let Err(e) = window.show() {
            warn!("Could not show the call prompt: {}", e);
        }
        return;
    }

    match build(app) {
        Ok(_) => info!("Showing the call prompt"),
        Err(e) => {
            warn!("Could not open the call prompt window, asking in the main window: {}", e);
            crate::tray::focus_main_window(app);
            let _ = app.emit_to("main", FALLBACK_EVENT, &call);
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

/// Close the card without an answer (the call ended, or recording started).
pub fn close<R: Runtime>(app: &AppHandle<R>) {
    set_pending(None);
    if let Some(window) = app.get_webview_window(PROMPT_LABEL) {
        if let Err(e) = window.close() {
            warn!("Could not close the call prompt: {}", e);
        }
    }
}

/// Close the card if it is asking about the app that stopped using the mic.
pub fn close_if_for<R: Runtime>(app: &AppHandle<R>, app_id: &str) {
    if pending().map(|c| c.app_id == app_id).unwrap_or(false) {
        close(app);
    }
}

/// The call the card is asking about, for the card itself.
#[tauri::command]
pub fn get_pending_call() -> Option<CallDetectedPayload> {
    pending()
}

/// The person's answer: `record`, `dismiss` or `ignore` (never ask for this app).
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
