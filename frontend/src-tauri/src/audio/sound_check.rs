//! The sound check: which microphone hears you, and where computer sound is
//! playing. Used by the guided sound check after setup and in Settings, so
//! nobody has to guess device names.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::Serialize;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

use super::output_activity::{output_activity, OutputActivity};

/// How loud one microphone got during the test.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MicProbe {
    pub name: String,
    /// Loudest sample heard, 0.0 to 1.0.
    pub peak: f32,
    pub is_default: bool,
}

/// Longest test allowed, so a stuck dialog can't hold every mic open.
const MAX_PROBE_MS: u64 = 10_000;

/// Every output device with its current level and the calling apps on it
/// (Windows; empty elsewhere).
#[tauri::command]
pub async fn get_output_activity() -> Result<Vec<OutputActivity>, String> {
    tokio::task::spawn_blocking(output_activity)
        .await
        .map_err(|e| e.to_string())
}

/// Listen on every microphone at once for `duration_ms` and report how loud
/// each one got. The person is asked to speak during the test, so the one
/// that heard them is the one to record.
#[tauri::command]
pub async fn probe_microphones(duration_ms: u64) -> Result<Vec<MicProbe>, String> {
    let duration = Duration::from_millis(duration_ms.clamp(500, MAX_PROBE_MS));
    // cpal streams aren't Send on every platform: open, wait and close them
    // all on one plain thread.
    tokio::task::spawn_blocking(move || probe_all(duration))
        .await
        .map_err(|e| e.to_string())?
}

fn probe_all(duration: Duration) -> Result<Vec<MicProbe>, String> {
    let host = cpal::default_host();
    let default_name = host.default_input_device().and_then(|d| d.name().ok());
    let devices = host
        .input_devices()
        .map_err(|e| format!("Couldn't list microphones: {e}"))?;

    let mut probes = Vec::new();
    let mut streams = Vec::new();
    for device in devices {
        let Ok(name) = device.name() else { continue };
        let peak = Arc::new(AtomicU32::new(0));
        match open_meter(&device, peak.clone()) {
            Ok(stream) => {
                streams.push(stream);
                probes.push((name, peak));
            }
            Err(e) => log::debug!("Sound check: skipping microphone '{}': {}", name, e),
        }
    }
    if probes.is_empty() {
        return Err("No microphone could be opened. Check that one is connected and that the app may use it.".into());
    }

    std::thread::sleep(duration);
    drop(streams);

    let mut results: Vec<MicProbe> = probes
        .into_iter()
        .map(|(name, peak)| MicProbe {
            is_default: default_name.as_deref() == Some(name.as_str()),
            peak: f32::from_bits(peak.load(Ordering::Relaxed)),
            name,
        })
        .collect();
    results.sort_by(|a, b| b.peak.partial_cmp(&a.peak).unwrap_or(std::cmp::Ordering::Equal));
    Ok(results)
}

/// Raise `peak` (an f32 stored as bits) to `value` if it is louder.
fn record_peak(peak: &AtomicU32, value: f32) {
    let mut current = peak.load(Ordering::Relaxed);
    while value > f32::from_bits(current) {
        match peak.compare_exchange_weak(current, value.to_bits(), Ordering::Relaxed, Ordering::Relaxed) {
            Ok(_) => break,
            Err(actual) => current = actual,
        }
    }
}

fn loudest<T: Copy>(data: &[T], to_f32: impl Fn(T) -> f32) -> f32 {
    data.iter().fold(0.0f32, |max, &s| max.max(to_f32(s).abs()))
}

fn open_meter(device: &cpal::Device, peak: Arc<AtomicU32>) -> Result<cpal::Stream, String> {
    let config = device.default_input_config().map_err(|e| e.to_string())?;
    let format = config.sample_format();
    let config: cpal::StreamConfig = config.into();
    let on_error = |e| log::debug!("Sound check stream error: {}", e);
    let stream = match format {
        cpal::SampleFormat::F32 => device.build_input_stream(
            &config,
            move |data: &[f32], _: &_| record_peak(&peak, loudest(data, |s| s)),
            on_error,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            &config,
            move |data: &[i16], _: &_| record_peak(&peak, loudest(data, |s| s as f32 / i16::MAX as f32)),
            on_error,
            None,
        ),
        cpal::SampleFormat::I32 => device.build_input_stream(
            &config,
            move |data: &[i32], _: &_| record_peak(&peak, loudest(data, |s| s as f32 / i32::MAX as f32)),
            on_error,
            None,
        ),
        cpal::SampleFormat::U16 => device.build_input_stream(
            &config,
            move |data: &[u16], _: &_| {
                record_peak(&peak, loudest(data, |s| (s as f32 - 32768.0) / 32768.0))
            },
            on_error,
            None,
        ),
        other => return Err(format!("unsupported sample format {other:?}")),
    }
    .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peaks_only_go_up() {
        let peak = AtomicU32::new(0);
        record_peak(&peak, 0.2);
        record_peak(&peak, 0.1);
        assert_eq!(f32::from_bits(peak.load(Ordering::Relaxed)), 0.2);
        record_peak(&peak, 0.7);
        assert_eq!(f32::from_bits(peak.load(Ordering::Relaxed)), 0.7);
    }

    #[test]
    fn loudest_uses_magnitude() {
        assert_eq!(loudest(&[0.1f32, -0.6, 0.3], |s| s), 0.6);
        assert!((loudest(&[i16::MIN / 2, 100], |s| s as f32 / i16::MAX as f32) - 0.5).abs() < 0.01);
    }
}
