//! Call detection: notice when another app starts using the microphone
//! (a Teams/Zoom/Meet call, usually) and offer to start recording.
//!
//! The app never starts recording on its own here; it only asks. Recording
//! people without telling them is illegal in many places.
//!
//! When the call app lets go of the microphone during a recording, it also
//! offers to stop the recording and write the summary. It never stops one
//! on its own.

pub mod platform;
pub mod prompt_window;

use log::{info, warn};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::RwLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use platform::MicApp;

const POLL_INTERVAL: Duration = Duration::from_secs(3);
/// Don't ask about the same app twice within this window (a call that drops
/// and reconnects shouldn't prompt again).
const REPROMPT_COOLDOWN: Duration = Duration::from_secs(120);
const SETTINGS_FILE: &str = "call_detection.json";
/// How long the microphone must stay free before "the call ended" is
/// offered, so a call app briefly releasing it doesn't interrupt.
const END_GRACE: Duration = Duration::from_secs(6);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IgnoredApp {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CallDetectionSettings {
    pub enabled: bool,
    #[serde(default)]
    pub ignored_apps: Vec<IgnoredApp>,
    /// Filled in when sent to the UI; not stored.
    #[serde(default, skip_deserializing)]
    pub supported: bool,
}

impl Default for CallDetectionSettings {
    fn default() -> Self {
        Self { enabled: true, ignored_apps: Vec::new(), supported: false }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallDetectedPayload {
    pub app_id: String,
    pub app_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallEndedPayload {
    pub app_id: String,
}

static SETTINGS: RwLock<Option<CallDetectionSettings>> = RwLock::new(None);

fn settings_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join(SETTINGS_FILE))
}

fn load_settings<R: Runtime>(app: &AppHandle<R>) -> CallDetectionSettings {
    if let Some(cached) = SETTINGS.read().ok().and_then(|s| s.clone()) {
        return cached;
    }
    let loaded = settings_path(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str::<CallDetectionSettings>(&text).ok())
        .unwrap_or_default();
    if let Ok(mut slot) = SETTINGS.write() {
        *slot = Some(loaded.clone());
    }
    loaded
}

fn store_settings<R: Runtime>(app: &AppHandle<R>, settings: CallDetectionSettings) -> Result<CallDetectionSettings, String> {
    if let Some(path) = settings_path(app) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
        std::fs::write(&path, text).map_err(|e| format!("Could not save call detection settings: {}", e))?;
    }
    if let Ok(mut slot) = SETTINGS.write() {
        *slot = Some(settings.clone());
    }
    Ok(with_support_flag(settings))
}

fn with_support_flag(mut settings: CallDetectionSettings) -> CallDetectionSettings {
    settings.supported = platform::detection_supported();
    settings
}

/// What the detector decided on one poll.
#[derive(Debug, Clone, PartialEq)]
pub enum DetectorEvent {
    Detected(MicApp),
    Ended(String),
}

/// Pure state machine so the prompting rules can be unit tested.
#[derive(Default)]
pub struct DetectorState {
    active: HashSet<String>,
    last_prompt: HashMap<String, Instant>,
}

impl DetectorState {
    pub fn step(
        &mut self,
        current: &[MicApp],
        recording: bool,
        enabled: bool,
        ignored: &HashSet<String>,
        now: Instant,
    ) -> Vec<DetectorEvent> {
        let mut events = Vec::new();
        let current_ids: HashSet<String> = current.iter().map(|a| a.id.clone()).collect();

        for app in current {
            let is_new = !self.active.contains(&app.id);
            if !is_new || recording || !enabled || ignored.contains(&app.id) {
                continue;
            }
            let cooled_down = self
                .last_prompt
                .get(&app.id)
                .map(|at| now.duration_since(*at) >= REPROMPT_COOLDOWN)
                .unwrap_or(true);
            if cooled_down {
                self.last_prompt.insert(app.id.clone(), now);
                events.push(DetectorEvent::Detected(app.clone()));
            }
        }

        for id in self.active.difference(&current_ids) {
            events.push(DetectorEvent::Ended(id.clone()));
        }

        // Apps already using the mic while we record are remembered as
        // active, so stopping the recording mid-call doesn't prompt again.
        self.active = current_ids;
        events
    }
}

/// Decides when to offer stopping a recording because the call ended.
/// Asks at most once per recording.
#[derive(Default)]
pub struct EndOfCallState {
    /// The call app that let go of the microphone, and when.
    quiet_since: Option<(MicApp, Instant)>,
    asked: bool,
}

impl EndOfCallState {
    /// `ended`: apps that stopped using the microphone on this poll.
    /// `current`: other apps still using it. Returns the app whose call
    /// ended once the microphone has stayed free for [`END_GRACE`].
    pub fn step(
        &mut self,
        ended: &[MicApp],
        current: &[MicApp],
        recording: bool,
        enabled: bool,
        now: Instant,
    ) -> Option<MicApp> {
        if !recording {
            *self = Self::default();
            return None;
        }
        if !enabled || self.asked {
            return None;
        }
        if !current.is_empty() {
            // Still on a call (or a new one started): not over yet.
            self.quiet_since = None;
            return None;
        }
        if self.quiet_since.is_none() {
            if let Some(app) = ended.first() {
                self.quiet_since = Some((app.clone(), now));
            }
        }
        match &self.quiet_since {
            Some((app, since)) if now.duration_since(*since) >= END_GRACE => {
                let app = app.clone();
                self.quiet_since = None;
                self.asked = true;
                Some(app)
            }
            _ => None,
        }
    }
}

/// Start the background detector. Safe to call once at startup.
pub fn start<R: Runtime>(app: AppHandle<R>) {
    if !platform::detection_supported() {
        info!("Call detection is not supported on this platform");
        return;
    }
    info!("Starting call detection");
    tauri::async_runtime::spawn(async move {
        let mut state = DetectorState::default();
        let mut end_of_call = EndOfCallState::default();
        // Names of apps seen on the last poll, to name a call once it ends.
        let mut last_seen: HashMap<String, String> = HashMap::new();
        let mut last_logged: Option<Vec<String>> = None;
        loop {
            tokio::time::sleep(POLL_INTERVAL).await;

            let settings = load_settings(&app);
            let recording = crate::audio::recording_commands::is_recording().await;
            // Recording started or stopped some other way: the open
            // question no longer applies.
            match prompt_window::open_kind() {
                Some(prompt_window::PromptKind::Started) if recording => prompt_window::close(&app),
                Some(prompt_window::PromptKind::Ended) if !recording => prompt_window::close(&app),
                _ => {}
            }
            let current = if settings.enabled {
                match tokio::task::spawn_blocking(platform::apps_using_microphone).await {
                    Ok(apps) => apps,
                    Err(e) => {
                        warn!("Call detection probe failed: {}", e);
                        continue;
                    }
                }
            } else {
                Vec::new()
            };
            // Log only when the set changes, so the log shows what was seen
            // without a line every few seconds. App names only.
            let names: Vec<String> = current.iter().map(|a| a.name.clone()).collect();
            if last_logged.as_ref() != Some(&names) {
                if names.is_empty() {
                    info!("Call detection: no other app is using the microphone");
                } else {
                    info!("Call detection: microphone in use by {}", names.join(", "));
                }
                last_logged = Some(names);
            }
            let ignored: HashSet<String> = settings.ignored_apps.iter().map(|a| a.id.clone()).collect();

            let events = state.step(&current, recording, settings.enabled, &ignored, Instant::now());
            let ended_calls: Vec<MicApp> = events
                .iter()
                .filter_map(|event| match event {
                    DetectorEvent::Ended(id) if !ignored.contains(id) => Some(MicApp {
                        id: id.clone(),
                        name: last_seen.get(id).cloned().unwrap_or_else(|| "The call app".to_string()),
                    }),
                    _ => None,
                })
                .collect();
            last_seen = current.iter().map(|a| (a.id.clone(), a.name.clone())).collect();
            if let Some(call) = end_of_call.step(&ended_calls, &current, recording, settings.enabled, Instant::now()) {
                info!("Call ended: {} stopped using the microphone during a recording", call.name);
                prompt_window::show_call_ended(&app, CallDetectedPayload { app_id: call.id, app_name: call.name });
            }

            for event in events {
                match event {
                    DetectorEvent::Detected(mic_app) => {
                        let onboarded = crate::onboarding::load_onboarding_status(&app)
                            .await
                            .map(|s| s.completed)
                            .unwrap_or(false);
                        if !onboarded {
                            continue;
                        }
                        info!("Call detected: {} is using the microphone", mic_app.name);
                        prompt_window::show(
                            &app,
                            CallDetectedPayload { app_id: mic_app.id, app_name: mic_app.name },
                        );
                    }
                    DetectorEvent::Ended(app_id) => {
                        prompt_window::close_start_prompt_for(&app, &app_id);
                        let _ = app.emit("call-ended", CallEndedPayload { app_id });
                    }
                }
            }
        }
    });
}

#[tauri::command]
pub async fn get_call_detection_settings<R: Runtime>(app: AppHandle<R>) -> Result<CallDetectionSettings, String> {
    Ok(with_support_flag(load_settings(&app)))
}

#[tauri::command]
pub async fn set_call_detection_enabled<R: Runtime>(app: AppHandle<R>, enabled: bool) -> Result<CallDetectionSettings, String> {
    let mut settings = load_settings(&app);
    settings.enabled = enabled;
    store_settings(&app, settings)
}

#[tauri::command]
pub async fn ignore_call_app<R: Runtime>(app: AppHandle<R>, app_id: String, app_name: String) -> Result<CallDetectionSettings, String> {
    let mut settings = load_settings(&app);
    if !settings.ignored_apps.iter().any(|a| a.id == app_id) {
        settings.ignored_apps.push(IgnoredApp { id: app_id, name: app_name });
    }
    store_settings(&app, settings)
}

#[tauri::command]
pub async fn unignore_call_app<R: Runtime>(app: AppHandle<R>, app_id: String) -> Result<CallDetectionSettings, String> {
    let mut settings = load_settings(&app);
    settings.ignored_apps.retain(|a| a.id != app_id);
    store_settings(&app, settings)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(id: &str) -> MicApp {
        MicApp::from_identifier(id)
    }

    #[test]
    fn prompts_once_when_an_app_starts_using_the_mic() {
        let mut s = DetectorState::default();
        let t = Instant::now();
        let none = HashSet::new();
        assert!(s.step(&[], false, true, &none, t).is_empty());
        let ev = s.step(&[app("ms-teams.exe")], false, true, &none, t);
        assert_eq!(ev, vec![DetectorEvent::Detected(app("ms-teams.exe"))]);
        // Still in the call: no second prompt.
        assert!(s.step(&[app("ms-teams.exe")], false, true, &none, t).is_empty());
        // Call ends.
        let ev = s.step(&[], false, true, &none, t);
        assert_eq!(ev, vec![DetectorEvent::Ended("microsoft teams".into())]);
    }

    #[test]
    fn no_prompt_while_recording_or_after_recording_stops_mid_call() {
        let mut s = DetectorState::default();
        let t = Instant::now();
        let none = HashSet::new();
        assert!(s.step(&[app("zoom.exe")], true, true, &none, t).is_empty());
        // Recording stopped, call still going: no prompt.
        assert!(s.step(&[app("zoom.exe")], false, true, &none, t).is_empty());
    }

    #[test]
    fn respects_disabled_ignored_and_cooldown() {
        let t = Instant::now();
        let mut s = DetectorState::default();
        assert!(s.step(&[app("zoom.exe")], false, false, &HashSet::new(), t).is_empty());

        let mut s = DetectorState::default();
        let ignored: HashSet<String> = [app("zoom.exe").id].into();
        assert!(s.step(&[app("zoom.exe")], false, true, &ignored, t).is_empty());

        let mut s = DetectorState::default();
        let none = HashSet::new();
        assert_eq!(s.step(&[app("zoom.exe")], false, true, &none, t).len(), 1);
        s.step(&[], false, true, &none, t);
        // Reconnect a few seconds later: no new prompt.
        let soon = t + Duration::from_secs(10);
        assert!(s.step(&[app("zoom.exe")], false, true, &none, soon).iter().all(|e| !matches!(e, DetectorEvent::Detected(_))));
        s.step(&[], false, true, &none, soon);
        // A new call later: prompt again.
        let later = t + Duration::from_secs(600);
        assert_eq!(s.step(&[app("zoom.exe")], false, true, &none, later).len(), 1);
    }

    #[test]
    fn offers_to_stop_once_the_call_has_ended() {
        let t0 = Instant::now();
        let teams = app("teams");
        let mut end = EndOfCallState::default();
        // Call ends during a recording: wait for the grace period first.
        assert_eq!(end.step(&[teams.clone()], &[], true, true, t0), None);
        assert_eq!(end.step(&[], &[], true, true, t0 + Duration::from_secs(3)), None);
        assert_eq!(end.step(&[], &[], true, true, t0 + END_GRACE), Some(teams.clone()));
        // Only once per recording.
        assert_eq!(end.step(&[teams.clone()], &[], true, true, t0 + Duration::from_secs(60)), None);
        assert_eq!(end.step(&[], &[], true, true, t0 + Duration::from_secs(90)), None);
        // A new recording can ask again.
        assert_eq!(end.step(&[], &[], false, true, t0 + Duration::from_secs(100)), None);
        let t1 = t0 + Duration::from_secs(200);
        assert_eq!(end.step(&[teams.clone()], &[], true, true, t1), None);
        assert_eq!(end.step(&[], &[], true, true, t1 + END_GRACE), Some(teams));
    }

    #[test]
    fn no_stop_offer_while_the_mic_is_still_in_use_or_when_off() {
        let t0 = Instant::now();
        let teams = app("teams");
        let zoom = app("zoom");
        let mut end = EndOfCallState::default();
        // Teams let go, but Zoom is still on the mic.
        assert_eq!(end.step(&[teams.clone()], &[zoom.clone()], true, true, t0), None);
        assert_eq!(end.step(&[], &[zoom], true, true, t0 + END_GRACE), None);
        // Mic came back within the grace period: no offer.
        let mut end = EndOfCallState::default();
        assert_eq!(end.step(&[teams.clone()], &[], true, true, t0), None);
        assert_eq!(end.step(&[], &[teams.clone()], true, true, t0 + Duration::from_secs(3)), None);
        assert_eq!(end.step(&[], &[teams.clone()], true, true, t0 + END_GRACE), None);
        // Not recording, or detection turned off.
        let mut end = EndOfCallState::default();
        assert_eq!(end.step(&[teams.clone()], &[], false, true, t0), None);
        assert_eq!(end.step(&[], &[], false, true, t0 + END_GRACE), None);
        let mut end = EndOfCallState::default();
        assert_eq!(end.step(&[teams], &[], true, false, t0), None);
        assert_eq!(end.step(&[], &[], true, false, t0 + END_GRACE), None);
    }

    #[test]
    fn names_and_identifiers() {
        assert_eq!(platform::identifier_from_windows_key("C:#Program Files#Zoom#bin#Zoom.exe", true), "Zoom.exe");
        assert_eq!(platform::identifier_from_windows_key("MSTeams_8wekyb3d8bbwe", false), "MSTeams");
        assert_eq!(app("Zoom.exe").name, "Zoom");
        assert_eq!(app("MSTeams").name, "Microsoft Teams");
        assert_eq!(app("chrome.exe").name, "Google Chrome");
        assert_eq!(app("someapp.exe").name, "Someapp");
        // The registry and the audio engine name Teams differently; both
        // must map to one app so a call prompts once.
        assert_eq!(app("MSTeams").id, app("ms-teams.exe").id);
        assert_eq!(app("someapp.exe").id, "someapp.exe");
        assert!(platform::is_own_app("neato_rewind.exe"));
    }

    #[test]
    fn calling_apps_exclude_browsers() {
        assert!(platform::is_calling_app("ms-teams.exe"));
        assert!(platform::is_calling_app("Zoom.exe"));
        assert!(!platform::is_calling_app("chrome.exe"));
        assert!(!platform::is_calling_app("spotify.exe"));
    }
}
