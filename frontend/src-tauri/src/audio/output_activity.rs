//! Which speaker or headset is the sound actually coming out of?
//!
//! "Default" system audio used to mean Windows' default output device. Calls
//! often play somewhere else (Teams and Zoom pick their own speaker, or use
//! the "communications" device), so the recording heard silence while the
//! call played on a headset. This module looks at every output device's
//! current peak level and the apps playing on it, and picks the device the
//! call is really on.
//!
//! Reading the meters opens no audio stream and costs a few COM calls, so it
//! is cheap enough to poll while recording.

use serde::Serialize;

/// One output device as it is right now.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OutputActivity {
    /// The device name as cpal reports it, so it can be recorded directly.
    pub name: String,
    /// Current peak level, 0.0 to 1.0.
    pub peak: f32,
    /// Windows' default output device.
    pub is_default: bool,
    /// Calling apps (Teams, Zoom, ...) with an active session on this device.
    pub call_apps: Vec<String>,
    /// Any app with an active session on this device.
    pub playing_apps: usize,
}

/// A peak below this is silence (or a hiss no one would call sound).
pub const AUDIBLE_PEAK: f32 = 0.01;

/// The device a recording should capture, or `None` to keep the default.
///
/// 1. A device a calling app is playing on wins: that is where the other
///    people's voices are, even during a pause in the conversation.
/// 2. Otherwise the loudest device that is making sound right now.
/// 3. Otherwise nothing is playing anywhere, and the default is as good a
///    guess as any.
///
/// Ties go to the default device, then to the first listed.
pub fn pick_output(devices: &[OutputActivity]) -> Option<String> {
    let best = |candidates: Vec<&OutputActivity>| {
        candidates
            .into_iter()
            .max_by(|a, b| {
                a.peak
                    .partial_cmp(&b.peak)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then(a.is_default.cmp(&b.is_default))
            })
            .map(|d| d.name.clone())
    };
    let calls: Vec<_> = devices.iter().filter(|d| !d.call_apps.is_empty()).collect();
    if !calls.is_empty() {
        return best(calls);
    }
    let sounding: Vec<_> = devices.iter().filter(|d| d.peak >= AUDIBLE_PEAK).collect();
    if !sounding.is_empty() {
        return best(sounding);
    }
    None
}

/// Whether a recording on `current` should move to another device: the call
/// (or, with no call app, the sound) is clearly somewhere else.
pub fn better_output(current: &str, devices: &[OutputActivity]) -> Option<String> {
    let here = devices.iter().find(|d| d.name == current);
    let here_has_call = here.is_some_and(|d| !d.call_apps.is_empty());
    let here_sounding = here.is_some_and(|d| d.peak >= AUDIBLE_PEAK);
    if here_has_call || here_sounding {
        return None;
    }
    pick_output(devices).filter(|name| name != current)
}

/// Every active output device with its level and the apps playing on it.
/// Empty where the platform has no such meters (macOS and Linux follow the
/// default output already).
pub fn output_activity() -> Vec<OutputActivity> {
    #[cfg(target_os = "windows")]
    {
        match unsafe { windows_impl::read_outputs() } {
            Ok(devices) => devices,
            Err(e) => {
                log::debug!("Output activity probe failed: {}", e);
                Vec::new()
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

/// The device to record for "Default system audio": where the call or sound
/// is, else `None` for the plain default.
pub fn smart_default_output() -> Option<String> {
    let devices = output_activity();
    let choice = pick_output(&devices);
    if let Some(name) = &choice {
        let default = devices.iter().find(|d| d.is_default).map(|d| d.name.as_str());
        if default != Some(name.as_str()) {
            log::info!(
                "System audio: recording '{}' rather than the default '{}' because sound is playing there",
                name,
                default.unwrap_or("none")
            );
        }
    }
    choice
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::OutputActivity;
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows::core::Interface;
    use windows::Win32::Devices::Properties::DEVPKEY_Device_FriendlyName;
    use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2,
        IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::StructuredStorage::PropVariantClear;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ,
    };
    use windows::Win32::System::Variant::VT_LPWSTR;

    pub(super) unsafe fn read_outputs() -> windows::core::Result<Vec<OutputActivity>> {
        // Balanced with CoUninitialize only when this call initialised COM.
        let initialised = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let result = (|| {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let default_id = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .ok()
                .and_then(|d| device_id(&d));
            let devices = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
            let mut out = Vec::new();
            for i in 0..devices.GetCount()? {
                let Ok(device) = devices.Item(i) else { continue };
                let Some(name) = friendly_name(&device) else { continue };
                let peak = device
                    .Activate::<IAudioMeterInformation>(CLSCTX_ALL, None)
                    .and_then(|meter| meter.GetPeakValue())
                    .unwrap_or(0.0);
                let (pids, playing_apps) = active_session_pids(&device);
                let call_apps = call_app_names(&pids);
                out.push(OutputActivity {
                    is_default: default_id.is_some() && device_id(&device) == default_id,
                    name,
                    peak,
                    call_apps,
                    playing_apps,
                });
            }
            Ok(out)
        })();
        if initialised {
            CoUninitialize();
        }
        result
    }

    unsafe fn device_id(device: &IMMDevice) -> Option<String> {
        let id = device.GetId().ok()?;
        let text = id.to_string().ok();
        windows::Win32::System::Com::CoTaskMemFree(Some(id.0 as *const _));
        text
    }

    /// The endpoint's friendly name, read the way cpal reads it so the two match.
    unsafe fn friendly_name(device: &IMMDevice) -> Option<String> {
        let store = device.OpenPropertyStore(STGM_READ).ok()?;
        let mut value = store
            .GetValue(&DEVPKEY_Device_FriendlyName as *const _ as *const _)
            .ok()?;
        let raw = &value.as_raw().Anonymous.Anonymous;
        let name = if raw.vt == VT_LPWSTR.0 {
            let ptr = *(&raw.Anonymous as *const _ as *const *const u16);
            if ptr.is_null() {
                None
            } else {
                let mut len = 0;
                while *ptr.offset(len) != 0 {
                    len += 1;
                }
                let wide = std::slice::from_raw_parts(ptr, len as usize);
                Some(OsString::from_wide(wide).to_string_lossy().into_owned())
            }
        } else {
            None
        };
        let _ = PropVariantClear(&mut value);
        name
    }

    /// Process ids with an active session on this device, and how many
    /// sessions are active.
    unsafe fn active_session_pids(device: &IMMDevice) -> (Vec<u32>, usize) {
        let mut pids = Vec::new();
        let mut active = 0;
        let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
            return (pids, active);
        };
        let Ok(sessions) = manager.GetSessionEnumerator() else {
            return (pids, active);
        };
        let own = std::process::id();
        for j in 0..sessions.GetCount().unwrap_or(0) {
            let Ok(session) = sessions.GetSession(j) else { continue };
            if session.GetState().ok() != Some(AudioSessionStateActive) {
                continue;
            }
            let Ok(session2) = session.cast::<IAudioSessionControl2>() else { continue };
            let Ok(pid) = session2.GetProcessId() else { continue };
            // pid 0 is the system sounds session; our own sessions don't count.
            if pid == 0 || pid == own {
                continue;
            }
            active += 1;
            if !pids.contains(&pid) {
                pids.push(pid);
            }
        }
        (pids, active)
    }

    fn call_app_names(pids: &[u32]) -> Vec<String> {
        if pids.is_empty() {
            return Vec::new();
        }
        crate::call_detection::platform::process_names(pids)
            .into_iter()
            .filter(|name| crate::call_detection::platform::is_calling_app(name))
            .map(|name| crate::call_detection::platform::friendly_app_name(&name))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(name: &str, peak: f32, is_default: bool, call: bool) -> OutputActivity {
        OutputActivity {
            name: name.into(),
            peak,
            is_default,
            call_apps: if call { vec!["Microsoft Teams".into()] } else { vec![] },
            playing_apps: usize::from(call || peak > 0.0),
        }
    }

    #[test]
    fn the_call_device_wins_even_when_quiet() {
        let devices = [
            device("Speakers", 0.4, true, false),
            device("Headset Earphone", 0.0, false, true),
        ];
        assert_eq!(pick_output(&devices).as_deref(), Some("Headset Earphone"));
    }

    #[test]
    fn without_a_call_the_loudest_device_wins() {
        let devices = [
            device("Speakers", 0.0, true, false),
            device("Monitor", 0.3, false, false),
            device("Headset", 0.05, false, false),
        ];
        assert_eq!(pick_output(&devices).as_deref(), Some("Monitor"));
    }

    #[test]
    fn silence_everywhere_keeps_the_default() {
        let devices = [device("Speakers", 0.0, true, false), device("Headset", 0.001, false, false)];
        assert_eq!(pick_output(&devices), None);
    }

    #[test]
    fn ties_go_to_the_default_device() {
        let devices = [
            device("Headset", 0.0, false, true),
            device("Speakers", 0.0, true, true),
        ];
        assert_eq!(pick_output(&devices).as_deref(), Some("Speakers"));
    }

    #[test]
    fn a_recording_moves_only_when_the_sound_is_clearly_elsewhere() {
        let call_on_headset = [
            device("Speakers", 0.0, true, false),
            device("Headset", 0.2, false, true),
        ];
        assert_eq!(better_output("Speakers", &call_on_headset).as_deref(), Some("Headset"));
        assert_eq!(better_output("Headset", &call_on_headset), None);

        // The current device is still playing: stay, even if another is louder.
        let both = [device("Speakers", 0.05, true, false), device("Monitor", 0.6, false, false)];
        assert_eq!(better_output("Speakers", &both), None);

        // Nothing playing anywhere: stay.
        let quiet = [device("Speakers", 0.0, true, false), device("Headset", 0.0, false, false)];
        assert_eq!(better_output("Speakers", &quiet), None);
    }
}
