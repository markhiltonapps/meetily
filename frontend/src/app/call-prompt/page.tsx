'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Mic, Square, X } from 'lucide-react';
import { BRAND } from '@/lib/brand';
import { useBlink } from '@/components/Mascot';

interface PendingCall {
  /** "started": record this call? "ended": stop the recording and summarize? */
  kind: 'started' | 'ended';
  appId: string;
  appName: string;
}

type Answer = 'record' | 'dismiss' | 'ignore' | 'stop';

/**
 * The corner card that asks whether to record a call, and, when the call
 * ends during a recording, whether to stop and summarize. It runs in its own
 * small always-on-top window (see call_detection/prompt_window.rs), so it
 * shows even when the main window is minimised or hidden in the tray.
 */
export default function CallPromptPage() {
  const [call, setCall] = useState<PendingCall | null>(null);
  const [busy, setBusy] = useState(false);
  const blinking = useBlink();

  useEffect(() => {
    invoke<PendingCall | null>('get_pending_call')
      .then((pending) => {
        setCall(pending);
        setBusy(false);
      })
      .catch((error) => console.error('Could not read the pending call', error));
    const unlisten = listen<PendingCall>('call-prompt-update', (event) => {
      setCall(event.payload);
      setBusy(false);
    }).catch((error) => {
      console.error('Could not listen for call updates', error);
      return () => {};
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const answer = async (action: Answer) => {
    setBusy(true);
    try {
      await invoke('call_prompt_respond', { action });
    } catch (error) {
      console.error('Could not answer the call prompt', error);
      setBusy(false);
    }
  };

  const appName = call?.appName ?? 'Another app';
  const ended = call?.kind === 'ended';

  return (
    <main className="h-screen w-screen overflow-hidden bg-brand-cream p-0 select-none">
      <div className="relative flex h-full gap-4 border border-brand-border px-5 py-3.5">
        <button
          type="button"
          aria-label="Close"
          onClick={() => answer('dismiss')}
          disabled={busy}
          className="absolute right-2 top-2 rounded-md p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-800"
        >
          <X className="h-4 w-4" />
        </button>

        <span
          aria-hidden
          className="relative mt-1 block h-[91px] w-[72px] flex-shrink-0 motion-safe:animate-mascot-float"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/mascot-rocket-wave.png"
            alt=""
            width={72}
            height={91}
            draggable={false}
            className="block h-full w-full object-contain"
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/mascot-rocket-wave-blink.png"
            alt=""
            width={72}
            height={91}
            draggable={false}
            className="absolute inset-0 block h-full w-full object-contain"
            style={{ opacity: blinking ? 1 : 0 }}
          />
        </span>

        <div className="flex min-w-0 flex-1 flex-col">
          {ended ? (
            <>
              <p className="font-display text-[15px] font-bold text-brand-ink">Looks like the call ended</p>
              <p className="mt-1 pr-4 text-sm leading-snug text-gray-700">
                <span className="font-semibold text-brand-ink">{appName}</span> stopped using your microphone. Stop
                recording and write the summary?
              </p>
            </>
          ) : (
            <>
              <p className="font-display text-[15px] font-bold text-brand-ink">Looks like a call started</p>
              <p className="mt-1 pr-4 text-sm leading-snug text-gray-700">
                <span className="font-semibold text-brand-ink">{appName}</span> is using your microphone. Record this
                call with {BRAND.productName}?
              </p>
              <p className="mt-0.5 text-xs text-gray-500">Let everyone on the call know you&apos;re recording.</p>
            </>
          )}

          {ended ? (
            <div className="mt-auto flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => answer('stop')}
                disabled={busy}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-brand-teal-ink px-3 py-1.5 text-sm font-semibold text-white hover:brightness-110 disabled:opacity-60"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                Stop &amp; summarize
              </button>
              <button
                type="button"
                onClick={() => answer('dismiss')}
                disabled={busy}
                className="whitespace-nowrap rounded-md border border-brand-border px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-60"
              >
                Keep recording
              </button>
            </div>
          ) : (
            <div className="mt-auto flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => answer('record')}
                disabled={busy}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-red-500 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-600 disabled:opacity-60"
              >
                <Mic className="h-4 w-4" />
                Record
              </button>
              <button
                type="button"
                onClick={() => answer('dismiss')}
                disabled={busy}
                className="whitespace-nowrap rounded-md border border-brand-border px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-60"
              >
                Not now
              </button>
            </div>
          )}
          {call && !ended && (
            <button
              type="button"
              onClick={() => answer('ignore')}
              disabled={busy}
              className="mt-1.5 self-start truncate text-xs text-gray-500 underline-offset-2 hover:underline"
            >
              Don&apos;t ask again for {call.appName}
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
