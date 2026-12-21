'use client';

import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { CheckCircle2, Loader2, Mic, Volume2, AlertTriangle, Play } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Mascot } from '@/components/Mascot';
import { fetchAudioDevices } from '@/lib/audioDevices';
import { useConfig } from '@/contexts/ConfigContext';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import {
  type MicProbe,
  type MicVerdict,
  type OutputActivity,
  getOutputActivity,
  judgeMicrophones,
  markSoundCheckDone,
  meterPercent,
  playTestSound,
  probeMicrophones,
  soundSource,
} from '@/lib/sound-check';

interface RecordingPreferences {
  device_selection_version: [number, number];
  preferred_mic_device: string | null;
  preferred_system_device: string | null;
  [key: string]: unknown;
}

const MIC_TEST_MS = 4000;

/** Fired after the sound check saves new devices, so open settings can refresh. */
export const SOUND_CHECK_SAVED_EVENT = 'neato:sound-check-saved';

function Meter({ peak, tone = 'teal' }: { peak: number; tone?: 'teal' | 'orange' }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-[#F0EEE6]">
      <div
        className={`h-full rounded-full transition-[width] duration-150 ${tone === 'teal' ? 'bg-[#45C4C2]' : 'bg-[#F75A33]'}`}
        style={{ width: `${meterPercent(peak)}%` }}
      />
    </div>
  );
}

function StepBadge({ done, children }: { done: boolean; children: React.ReactNode }) {
  return (
    <div
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
        done ? 'bg-[#45C4C2] text-white' : 'bg-[#F0EEE6] text-[#291A14]'
      }`}
    >
      {done ? <CheckCircle2 className="h-5 w-5" /> : children}
    </div>
  );
}

/**
 * A two-part check anyone can finish: say a few words (we find the mic that
 * heard you), then play some sound (we find the speaker it comes out of). On
 * Windows, system audio is then set to follow the call automatically.
 */
export function SoundCheckDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { setSelectedDevices } = useConfig();
  const { isRecording } = useRecordingState();
  const [isWindows, setIsWindows] = useState(false);

  const [micState, setMicState] = useState<'idle' | 'listening' | 'done' | 'error'>('idle');
  const [micProbes, setMicProbes] = useState<MicProbe[]>([]);
  const [micVerdict, setMicVerdict] = useState<MicVerdict | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(0);

  const [outputs, setOutputs] = useState<OutputActivity[]>([]);
  const [soundFoundOn, setSoundFoundOn] = useState<OutputActivity | null>(null);
  const [playing, setPlaying] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    import('@tauri-apps/plugin-os')
      .then(({ platform }) => setIsWindows(platform() === 'windows'))
      .catch(() => setIsWindows(navigator.userAgent.includes('Windows')));
  }, []);

  // Start fresh each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setMicState('idle');
    setMicProbes([]);
    setMicVerdict(null);
    setMicError(null);
    setSoundFoundOn(null);
    setOutputs([]);
  }, [open]);

  // Live speaker meters while the dialog is open (Windows reports them).
  useEffect(() => {
    if (!open || !isWindows) return;
    let stopped = false;
    const tick = async () => {
      try {
        const next = await getOutputActivity();
        if (stopped) return;
        setOutputs(next);
        const source = soundSource(next);
        if (source) setSoundFoundOn((prev) => prev ?? source);
      } catch {
        // A failed read just leaves the last levels on screen.
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 250);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [open, isWindows]);

  const testMicrophone = useCallback(async () => {
    setMicState('listening');
    setMicError(null);
    setCountdown(Math.round(MIC_TEST_MS / 1000));
    const timer = setInterval(() => setCountdown((c) => Math.max(0, c - 1)), 1000);
    try {
      const probes = await probeMicrophones(MIC_TEST_MS);
      setMicProbes(probes);
      setMicVerdict(judgeMicrophones(probes));
      setMicState('done');
    } catch (error) {
      setMicError(String(error));
      setMicState('error');
    } finally {
      clearInterval(timer);
    }
  }, []);

  const playChime = useCallback(async () => {
    setPlaying(true);
    try {
      await playTestSound();
    } finally {
      setPlaying(false);
    }
  }, []);

  const micReady = micState === 'done' && micVerdict !== null && micVerdict.kind !== 'silent';
  const soundReady = !isWindows || soundFoundOn !== null;

  const finish = useCallback(async () => {
    setSaving(true);
    try {
      const prefs = await invoke<RecordingPreferences>('get_recording_preferences');
      let mic = prefs.preferred_mic_device;
      if (micVerdict?.kind === 'default') mic = null;
      else if (micVerdict?.kind === 'other') {
        // Save it only under a name the recorder knows (Linux lists sound-server
        // names rather than the ones the test sees); otherwise keep the setting.
        const known = await fetchAudioDevices().catch(() => []);
        const name = micVerdict.heard.name;
        if (known.some((d) => d.device_type === 'Input' && d.name === name)) mic = name;
      }
      // On Windows "Default" now follows the call to whichever speaker or
      // headset it plays on, so it is the right choice for everyone there.
      const system = isWindows ? null : prefs.preferred_system_device;
      const next: RecordingPreferences = {
        ...prefs,
        device_selection_version: [
          mic !== prefs.preferred_mic_device ? 1 : prefs.device_selection_version[0],
          system !== prefs.preferred_system_device ? 1 : prefs.device_selection_version[1],
        ],
        preferred_mic_device: mic,
        preferred_system_device: system,
      };
      await invoke('set_recording_preferences', { preferences: next });
      setSelectedDevices({ micDevice: mic, systemDevice: system });
      markSoundCheckDone();
      window.dispatchEvent(new Event(SOUND_CHECK_SAVED_EVENT));
      toast.success('Sound check complete', { description: "You're ready to record." });
      onOpenChange(false);
    } catch (error) {
      toast.error("Couldn't save your sound settings", { description: String(error) });
    } finally {
      setSaving(false);
    }
  }, [isWindows, micVerdict, onOpenChange, setSelectedDevices]);

  const skip = () => {
    markSoundCheckDone();
    onOpenChange(false);
  };

  const loudestOutputs = [...outputs].sort((a, b) => b.peak - a.peak).slice(0, 4);
  const busy = saving || micState === 'listening';

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <Mascot size={56} />
            <div>
              <DialogTitle className="font-['Space_Mono'] text-base uppercase tracking-wide">Quick sound check</DialogTitle>
              <DialogDescription>
                Two quick tests so every recording catches you and the people you&apos;re talking to.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {isRecording ? (
          <p className="rounded-lg bg-[#F0EEE6] p-3 text-sm text-[#74625A]">
            Stop the current recording to run a sound check.
          </p>
        ) : (
          <div className="space-y-4">
            {/* 1. Microphone */}
            <section className="rounded-xl border border-[#CFC2BE] p-4">
              <div className="flex gap-3">
                <StepBadge done={micReady}>
                  <Mic className="h-4 w-4" />
                </StepBadge>
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold text-[#291A14]">1. Your voice</h3>
                  {micState === 'idle' && (
                    <p className="text-sm text-[#74625A]">Press the button, then say a few words, like “Hi, this is a test.”</p>
                  )}
                  {micState === 'listening' && (
                    <p className="text-sm font-medium text-[#1E6B6B]">Listening… keep talking ({countdown})</p>
                  )}
                  {micState === 'done' && micVerdict?.kind === 'silent' && (
                    <p className="flex items-start gap-1.5 text-sm text-[#F75A33]">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      We didn&apos;t hear you. Check your microphone isn&apos;t muted (look for a mute switch or key), then test again.
                    </p>
                  )}
                  {micState === 'done' && micVerdict && micVerdict.kind !== 'silent' && (
                    <p className="text-sm text-[#1E6B6B]">
                      ✓ We heard you on <strong>{micVerdict.heard.name}</strong>
                      {micVerdict.kind === 'other' ? ". We'll use this microphone." : '.'}
                    </p>
                  )}
                  {micState === 'error' && <p className="text-sm text-[#F75A33]">{micError}</p>}

                  {micProbes.length > 0 && (
                    <ul className="mt-2 space-y-1.5">
                      {micProbes.slice(0, 4).map((probe) => (
                        <li key={probe.name} className="text-xs text-[#74625A]">
                          <div className="mb-0.5 truncate">
                            {probe.name}
                            {probe.isDefault ? ' (default)' : ''}
                          </div>
                          <Meter peak={probe.peak} />
                        </li>
                      ))}
                    </ul>
                  )}

                  <Button
                    size="sm"
                    variant={micReady ? 'outline' : 'default'}
                    className="mt-3"
                    disabled={micState === 'listening'}
                    onClick={() => void testMicrophone()}
                  >
                    {micState === 'listening' ? (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    ) : (
                      <Mic className="mr-1.5 h-4 w-4" />
                    )}
                    {micState === 'idle' ? 'Test my microphone' : 'Test again'}
                  </Button>
                </div>
              </div>
            </section>

            {/* 2. Computer sound */}
            <section className="rounded-xl border border-[#CFC2BE] p-4">
              <div className="flex gap-3">
                <StepBadge done={isWindows && soundFoundOn !== null}>
                  <Volume2 className="h-4 w-4" />
                </StepBadge>
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold text-[#291A14]">2. Sound from your computer</h3>
                  {isWindows ? (
                    soundFoundOn ? (
                      <p className="text-sm text-[#1E6B6B]">
                        ✓ Sound is playing on <strong>{soundFoundOn.name}</strong>. During meetings we record whichever
                        speaker or headset your call uses, automatically, even if you switch mid-meeting.
                      </p>
                    ) : (
                      <p className="text-sm text-[#74625A]">
                        Play the test sound, or any video or music, through the speakers or headset you use for calls.
                      </p>
                    )
                  ) : (
                    <p className="text-sm text-[#74625A]">
                      Your computer&apos;s sound is recorded automatically. Play the test sound to make sure your speakers are on.
                    </p>
                  )}

                  {isWindows && loudestOutputs.length > 0 && (
                    <ul className="mt-2 space-y-1.5">
                      {loudestOutputs.map((output) => (
                        <li key={output.name} className="text-xs text-[#74625A]">
                          <div className="mb-0.5 flex justify-between gap-2">
                            <span className="truncate">
                              {output.name}
                              {output.isDefault ? ' (default)' : ''}
                            </span>
                            {output.callApps.length > 0 && (
                              <span className="shrink-0 rounded bg-[#F2C84A]/40 px-1.5 text-[#291A14]">
                                {output.callApps.join(', ')}
                              </span>
                            )}
                          </div>
                          <Meter peak={output.peak} tone="orange" />
                        </li>
                      ))}
                    </ul>
                  )}

                  <Button size="sm" variant="outline" className="mt-3" disabled={playing} onClick={() => void playChime()}>
                    {playing ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Play className="mr-1.5 h-4 w-4" />}
                    Play test sound
                  </Button>
                </div>
              </div>
            </section>
          </div>
        )}

        <div className="mt-2 flex items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={skip} disabled={busy}>
            Skip for now
          </Button>
          <Button
            onClick={() => void finish()}
            disabled={busy || isRecording || !micReady}
            className="bg-[#F75A33] text-white hover:bg-[#e04e29]"
            title={!micReady ? 'Test your microphone first' : undefined}
          >
            {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            {soundReady ? 'All set' : 'Save without the sound test'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Ask the sound check to open from anywhere (Settings uses this). */
export const OPEN_SOUND_CHECK_EVENT = 'neato:open-sound-check';

export function openSoundCheck(): void {
  window.dispatchEvent(new Event(OPEN_SOUND_CHECK_EVENT));
}

/**
 * Mounted once in the app shell. Opens the sound check the first time the app
 * is used after onboarding, opens it again on request, and tells the person
 * when recording follows their call to a different speaker or headset.
 */
export function SoundCheckLauncher() {
  const [open, setOpen] = useState(false);
  const { isRecording } = useRecordingState();

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_SOUND_CHECK_EVENT, show);
    return () => window.removeEventListener(OPEN_SOUND_CHECK_EVENT, show);
  }, []);

  // First run: give the main screen a moment to settle, then offer the check.
  useEffect(() => {
    if (isRecording) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      import('@/lib/sound-check').then(({ soundCheckDone }) => {
        if (!cancelled && !soundCheckDone()) setOpen(true);
      });
    }, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isRecording]);

  useEffect(() => {
    const unlisten = listen<{ device_name: string; device_label?: string }>('system-audio-switched', (event) => {
      const name = event.payload.device_label || event.payload.device_name;
      toast.info(`Now recording meeting audio from ${name}`, {
        description: 'Your call is playing there, so we switched automatically.',
      });
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  return <SoundCheckDialog open={open} onOpenChange={setOpen} />;
}
