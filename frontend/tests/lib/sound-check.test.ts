import { describe, expect, test } from 'bun:test';
import { judgeMicrophones, meterPercent, soundSource, type MicProbe, type OutputActivity } from '@/lib/sound-check';

const mic = (name: string, peak: number, isDefault = false): MicProbe => ({ name, peak, isDefault });
const out = (name: string, peak: number, isDefault = false, callApps: string[] = []): OutputActivity =>
  ({ name, peak, isDefault, callApps, playingApps: callApps.length });

describe('judgeMicrophones', () => {
  test('nobody heard on any microphone', () => {
    expect(judgeMicrophones([mic('Built-in', 0.01, true), mic('USB', 0.02)])).toEqual({ kind: 'silent' });
    expect(judgeMicrophones([])).toEqual({ kind: 'silent' });
  });

  test('keeps the default when it heard the person', () => {
    const verdict = judgeMicrophones([mic('Built-in', 0.2, true), mic('Webcam', 0.3)]);
    expect(verdict.kind).toBe('default');
  });

  test('switches when only another microphone heard them', () => {
    const verdict = judgeMicrophones([mic('Built-in', 0.0, true), mic('Headset Microphone', 0.4)]);
    expect(verdict).toEqual({ kind: 'other', heard: mic('Headset Microphone', 0.4) });
  });

  test('switches when the default barely heard them', () => {
    const verdict = judgeMicrophones([mic('Built-in', 0.05, true), mic('Headset Microphone', 0.5)]);
    expect(verdict.kind).toBe('other');
  });
});

describe('soundSource', () => {
  test('finds the speaker that is playing', () => {
    expect(soundSource([out('Speakers', 0, true), out('Headset', 0.3)])?.name).toBe('Headset');
  });

  test('a calling app counts even in a quiet moment', () => {
    expect(soundSource([out('Speakers', 0, true), out('Headset', 0, false, ['Microsoft Teams'])])?.name).toBe('Headset');
  });

  test('nothing playing', () => {
    expect(soundSource([out('Speakers', 0.001, true)])).toBeNull();
  });
});

test('meterPercent lifts quiet levels and clamps', () => {
  expect(meterPercent(0)).toBe(0);
  expect(meterPercent(0.04)).toBe(20);
  expect(meterPercent(2)).toBe(100);
});
