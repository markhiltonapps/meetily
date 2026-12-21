//! Platform probes: which apps are using the microphone right now.
//!
//! Kept free of Tauri types so it can be type-checked for every target.

/// An app that is currently using the microphone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MicApp {
    /// Stable, lowercase key used for "don't ask again". Known apps share one
    /// key however they were found (`microsoft teams`); others use their
    /// executable or package name (`someapp.exe`).
    pub id: String,
    /// Name shown to the user (e.g. `Microsoft Teams`).
    pub name: String,
}

impl MicApp {
    pub fn from_identifier(identifier: &str) -> Self {
        let raw = identifier.trim().to_lowercase();
        match known_app_name(&raw) {
            Some(name) => MicApp { id: name.to_lowercase(), name: name.to_string() },
            None => MicApp { name: friendly_app_name(&raw), id: raw },
        }
    }
}

/// A dedicated calling or meeting app (not a browser, which plays all sorts
/// of sound).
pub fn is_calling_app(id: &str) -> bool {
    matches!(
        known_app_name(id),
        Some(
            "Microsoft Teams" | "Zoom" | "Webex" | "Slack" | "Discord" | "Skype"
                | "GoTo Meeting" | "FaceTime" | "WhatsApp" | "RingCentral"
        )
    )
}

/// The display name of a well-known calling app or browser, if this is one.
fn known_app_name(id: &str) -> Option<&'static str> {
    let id = id.to_lowercase();
    let stem = id.trim_end_matches(".exe").trim_end_matches(".app");
    let known: &[(&[&str], &str)] = &[
        (&["ms-teams", "teams", "msteams", "microsoftteams", "microsoft teams"], "Microsoft Teams"),
        (&["zoom", "cpthost", "zoom.us"], "Zoom"),
        (&["webex", "ciscocollabhost", "atmgr", "webexmta", "cisco webex meetings"], "Webex"),
        (&["slack"], "Slack"),
        (&["discord"], "Discord"),
        (&["skype"], "Skype"),
        (&["g2mcomm", "gotomeeting", "goto", "goto meeting"], "GoTo Meeting"),
        (&["facetime"], "FaceTime"),
        (&["whatsapp"], "WhatsApp"),
        (&["ringcentral"], "RingCentral"),
        (&["chrome", "google chrome"], "Google Chrome"),
        (&["msedge", "microsoft edge"], "Microsoft Edge"),
        (&["firefox"], "Firefox"),
        (&["msedgewebview2"], "A web app"),
        (&["brave", "brave browser"], "Brave"),
        (&["opera"], "Opera"),
        (&["arc"], "Arc"),
        (&["safari"], "Safari"),
    ];
    known
        .iter()
        .find(|(keys, _)| keys.iter().any(|k| *k == stem))
        .map(|(_, name)| *name)
}

/// Map a process or package identifier to a name people recognise.
pub fn friendly_app_name(id: &str) -> String {
    if let Some(name) = known_app_name(id) {
        return name.to_string();
    }
    let id = id.to_lowercase();
    let stem = id.trim_end_matches(".exe").trim_end_matches(".app");
    // Unknown app: tidy up the file stem ("my-app" -> "My-app").
    let mut chars = stem.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => "Another app".to_string(),
    }
}

/// Turn a Windows CapabilityAccessManager key name into an identifier.
///
/// Non-packaged apps are stored as their full path with `#` for `\`
/// (`C:#Program Files#Zoom#bin#Zoom.exe`); packaged apps use their package
/// family name (`MSTeams_8wekyb3d8bbwe`).
pub fn identifier_from_windows_key(key_name: &str, non_packaged: bool) -> String {
    if non_packaged {
        key_name.rsplit('#').next().unwrap_or(key_name).to_string()
    } else {
        key_name.split('_').next().unwrap_or(key_name).to_string()
    }
}

/// True for our own process, which must never trigger a prompt.
pub fn is_own_app(id: &str) -> bool {
    let id = id.to_lowercase();
    if id.contains("neato") {
        return true;
    }
    std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_lowercase()))
        .map(|own| own == id)
        .unwrap_or(false)
}

/// Windows: union of two sources, because neither sees every app.
/// - The privacy registry (what drives the "app is using your microphone"
///   indicator) covers apps that go through the permission system.
/// - Active capture sessions in the Windows audio engine cover any app that
///   is recording through shared-mode audio, whatever the registry says.
#[cfg(target_os = "windows")]
pub fn apps_using_microphone() -> Vec<MicApp> {
    let mut out = windows_probe::registry_apps();
    out.extend(windows_probe::audio_session_apps());
    out.retain(|app| !is_own_app(&app.id));
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out.dedup_by(|a, b| a.id == b.id);
    out
}

/// Executable names (lowercase) for process ids, looking past helper
/// processes such as WebView2 to the app that owns them.
#[cfg(target_os = "windows")]
pub fn process_names(pids: &[u32]) -> Vec<String> {
    windows_probe::names_for_pids(pids)
}

#[cfg(target_os = "windows")]
mod windows_probe {
    use super::{identifier_from_windows_key, MicApp};

    pub fn registry_apps() -> Vec<MicApp> {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        const BASE: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";

        fn collect(key: &RegKey, non_packaged: bool, out: &mut Vec<MicApp>) {
            for name in key.enum_keys().flatten() {
                if !non_packaged && name.eq_ignore_ascii_case("NonPackaged") {
                    continue;
                }
                let Ok(sub) = key.open_subkey(&name) else { continue };
                let start: u64 = sub.get_value("LastUsedTimeStart").unwrap_or(0);
                let stop: u64 = sub.get_value("LastUsedTimeStop").unwrap_or(1);
                // A start time with no stop time means the app has the mic open now.
                if start > 0 && stop == 0 {
                    out.push(MicApp::from_identifier(&identifier_from_windows_key(&name, non_packaged)));
                }
            }
        }

        let mut out = Vec::new();
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(root) = hkcu.open_subkey(BASE) {
            collect(&root, false, &mut out);
            if let Ok(non_packaged) = root.open_subkey("NonPackaged") {
                collect(&non_packaged, true, &mut out);
            }
        }
        out
    }

    /// Processes with an active capture session on any microphone.
    pub fn audio_session_apps() -> Vec<MicApp> {
        let pids = match unsafe { active_capture_pids() } {
            Ok(pids) => pids,
            Err(e) => {
                log::debug!("Call detection: audio session probe failed: {}", e);
                return Vec::new();
            }
        };
        if pids.is_empty() {
            return Vec::new();
        }
        names_for_pids(&pids).into_iter().map(|name| MicApp::from_identifier(&name)).collect()
    }

    unsafe fn active_capture_pids() -> windows::core::Result<Vec<u32>> {
        use windows::core::Interface;
        use windows::Win32::Media::Audio::{
            eCapture, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2,
            IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
        };
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
        };

        // Balanced with CoUninitialize only when this call initialised COM.
        let initialised = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let result = (|| {
            let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let devices = enumerator.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)?;
            let mut pids = Vec::new();
            for i in 0..devices.GetCount()? {
                let Ok(device) = devices.Item(i) else { continue };
                let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else { continue };
                let Ok(sessions) = manager.GetSessionEnumerator() else { continue };
                for j in 0..sessions.GetCount().unwrap_or(0) {
                    let Ok(session) = sessions.GetSession(j) else { continue };
                    if session.GetState().ok() != Some(AudioSessionStateActive) {
                        continue;
                    }
                    let Ok(session2) = session.cast::<IAudioSessionControl2>() else { continue };
                    if let Ok(pid) = session2.GetProcessId() {
                        if pid != 0 && !pids.contains(&pid) {
                            pids.push(pid);
                        }
                    }
                }
            }
            Ok(pids)
        })();
        if initialised {
            CoUninitialize();
        }
        result
    }

    /// Executable names for the given process ids. Browser-engine helpers
    /// (WebView2, used by the new Teams) are named after the app hosting them.
    pub fn names_for_pids(pids: &[u32]) -> Vec<String> {
        use sysinfo::{Pid, ProcessesToUpdate, System};

        let mut system = System::new();
        system.refresh_processes(ProcessesToUpdate::All, true);
        let mut names = Vec::new();
        for pid in pids {
            let mut current = system.process(Pid::from_u32(*pid));
            let mut name = None;
            // Walk up a few parents past helper processes.
            for _ in 0..4 {
                let Some(process) = current else { break };
                let n = process.name().to_string_lossy().to_lowercase();
                if is_helper_process(&n) {
                    current = process.parent().and_then(|p| system.process(p));
                    if name.is_none() {
                        name = Some(n);
                    }
                    continue;
                }
                name = Some(n);
                break;
            }
            if let Some(n) = name {
                names.push(n);
            }
        }
        names
    }

    fn is_helper_process(name: &str) -> bool {
        matches!(name, "msedgewebview2.exe" | "ms-teams_modulehost.exe" | "audiodg.exe")
    }
}

#[cfg(target_os = "macos")]
pub fn apps_using_microphone() -> Vec<MicApp> {
    if !macos::default_input_running_somewhere() {
        return Vec::new();
    }
    // macOS reports that the microphone is in use, not by whom. Name the
    // meeting app that is running, if any.
    let mut system = sysinfo::System::new();
    system.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let running: Vec<String> = system
        .processes()
        .values()
        .map(|p| p.name().to_string_lossy().to_lowercase())
        .collect();
    // In-meeting processes first (Zoom's CptHost only runs during a meeting).
    const PRIORITY: &[&str] = &[
        "cpthost", "zoom.us", "msteams", "microsoft teams", "webex", "facetime",
        "slack", "discord", "skype", "whatsapp", "ringcentral",
    ];
    for candidate in PRIORITY {
        if running.iter().any(|name| name == candidate) {
            let app = MicApp::from_identifier(candidate);
            return vec![MicApp { id: app.name.to_lowercase(), name: app.name }];
        }
    }
    vec![MicApp { id: "microphone".to_string(), name: "Another app".to_string() }]
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;

    #[repr(C)]
    struct AudioObjectPropertyAddress {
        selector: u32,
        scope: u32,
        element: u32,
    }

    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioObjectGetPropertyData(
            object_id: u32,
            address: *const AudioObjectPropertyAddress,
            qualifier_size: u32,
            qualifier: *const c_void,
            data_size: *mut u32,
            data: *mut c_void,
        ) -> i32;
    }

    const fn fourcc(code: &[u8; 4]) -> u32 {
        ((code[0] as u32) << 24) | ((code[1] as u32) << 16) | ((code[2] as u32) << 8) | (code[3] as u32)
    }

    const SYSTEM_OBJECT: u32 = 1;
    const SCOPE_GLOBAL: u32 = fourcc(b"glob");
    const ELEMENT_MAIN: u32 = 0;
    const DEFAULT_INPUT_DEVICE: u32 = fourcc(b"dIn ");
    const DEVICE_IS_RUNNING_SOMEWHERE: u32 = fourcc(b"gone");

    fn get_u32(object_id: u32, selector: u32) -> Option<u32> {
        let address = AudioObjectPropertyAddress { selector, scope: SCOPE_GLOBAL, element: ELEMENT_MAIN };
        let mut value: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                object_id,
                &address,
                0,
                std::ptr::null(),
                &mut size,
                &mut value as *mut u32 as *mut c_void,
            )
        };
        (status == 0).then_some(value)
    }

    pub fn default_input_running_somewhere() -> bool {
        match get_u32(SYSTEM_OBJECT, DEFAULT_INPUT_DEVICE) {
            Some(device) if device != 0 => get_u32(device, DEVICE_IS_RUNNING_SOMEWHERE).unwrap_or(0) != 0,
            _ => false,
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn apps_using_microphone() -> Vec<MicApp> {
    // Not supported on this platform yet.
    Vec::new()
}

/// Whether this platform can detect calls at all.
pub fn detection_supported() -> bool {
    cfg!(any(target_os = "windows", target_os = "macos"))
}
