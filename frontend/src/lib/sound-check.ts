/**
 * The guided sound check: which microphone heard the person, and whether
 * computer sound reaches a speaker we can record. The decisions live here so
 * they can be tested; SoundCheckDialog only draws them.
 */
import { invoke } from '@tauri-apps/api/core';

export interface MicProbe {
  name: string;
  /** Loudest sample heard during the test, 0 to 1. */
  peak: number;
  isDefault: boolean;
}

export interface OutputActivity {
  name: string;
  peak: number;
  isDefault: boolean;
  callApps: string[];
  playingApps: number;
}

/** A spoken word reaches at least this on a working microphone. */
export const MIC_HEARD = 0.04;
/** Computer sound counts as playing at this peak. */
export const SOUND_PLAYING = 0.01;

const DONE_KEY = 'neato.soundCheckDone';

export type MicVerdict =
  /** Nobody was heard: the mic is muted, unplugged or blocked. */
  | { kind: 'silent' }
  /** Heard on the default microphone: keep "Default". */
  | { kind: 'default'; heard: MicProbe }
  /** Heard on another microphone, which should be used instead. */
  | { kind: 'other'; heard: MicProbe };

/**
 * Pick the microphone to record. The default wins whenever it heard the
 * person clearly, so an unchanged setup stays unchanged; another device wins
 * only when it heard them and the default didn't (or barely did).
 */
export function judgeMicrophones(probes: readonly MicProbe[]): MicVerdict {
  const loudest = [...probes].sort((a, b) => b.peak - a.peak)[0];
  if (!loudest || loudest.peak < MIC_HEARD) return { kind: 'silent' };
  const fallback = probes.find((p) => p.isDefault);
  if (fallback && fallback.peak >= MIC_HEARD && fallback.peak * 3 >= loudest.peak) {
    return { kind: 'default', heard: fallback };
  }
  return loudest.isDefault ? { kind: 'default', heard: loudest } : { kind: 'other', heard: loudest };
}

/** The device computer sound is coming out of, if any. A calling app counts as sound. */
export function soundSource(outputs: readonly OutputActivity[]): OutputActivity | null {
  const playing = outputs.filter((o) => o.peak >= SOUND_PLAYING || o.callApps.length > 0);
  if (playing.length === 0) return null;
  return playing.sort((a, b) => b.peak - a.peak || Number(b.isDefault) - Number(a.isDefault))[0];
}

/** Bar width for a level: speech and music sit low on a linear scale, so lift them. */
export function meterPercent(peak: number): number {
  if (!(peak > 0)) return 0;
  return Math.min(100, Math.round(Math.sqrt(Math.min(peak, 1)) * 100));
}

export const probeMicrophones = (durationMs: number) =>
  invoke<MicProbe[]>('probe_microphones', { durationMs });

export const getOutputActivity = () => invoke<OutputActivity[]>('get_output_activity');

export function soundCheckDone(): boolean {
  try {
    return window.localStorage.getItem(DONE_KEY) === '1';
  } catch {
    return true;
  }
}

export function markSoundCheckDone(): void {
  try {
    window.localStorage.setItem(DONE_KEY, '1');
  } catch {
    // Private mode or storage full: the check just offers itself again.
  }
}

/** A short, friendly two-note chime through the default speaker. */
export async function playTestSound(): Promise<void> {
  const AudioContextClass: typeof AudioContext | undefined =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) return;
  const context = new AudioContextClass();
  const notes = [659.25, 880, 659.25, 880];
  notes.forEach((frequency, index) => {
    const start = context.currentTime + index * 0.35;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.35, start + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.34);
  });
  await new Promise((resolve) => setTimeout(resolve, notes.length * 350 + 100));
  await context.close();
}
