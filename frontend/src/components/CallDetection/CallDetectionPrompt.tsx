'use client';

import { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { usePathname, useRouter } from 'next/navigation';
import { Mic } from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Mascot } from '@/components/Mascot';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { BRAND } from '@/lib/brand';
import { CallDetectedPayload, ignoreCallApp } from './api';

/**
 * Asks whether to record when another app (Teams, Zoom, a browser on
 * Google Meet...) starts using the microphone. Never records on its own.
 *
 * Normally the question is a corner card in its own window (app/call-prompt),
 * so it shows while this window is hidden; this component then only starts
 * the recording when the card's Record button is clicked. The dialog below is
 * the fallback for when that window can't be opened.
 */
export function CallDetectionPrompt() {
  const router = useRouter();
  const pathname = usePathname();
  const { isRecording } = useRecordingState();
  const [call, setCall] = useState<CallDetectedPayload | null>(null);

  useEffect(() => {
    const unlistenDetected = listen<CallDetectedPayload>('call-detected', (event) => {
      setCall(event.payload);
    });
    const unlistenEnded = listen<{ appId: string }>('call-ended', (event) => {
      setCall((current) => (current?.appId === event.payload.appId ? null : current));
    });
    return () => {
      unlistenDetected.then((fn) => fn());
      unlistenEnded.then((fn) => fn());
    };
  }, []);

  // A recording started some other way: the question no longer applies.
  useEffect(() => {
    if (isRecording) setCall(null);
  }, [isRecording]);

  const startRecording = useCallback(() => {
    setCall(null);
    if (pathname === '/') {
      window.dispatchEvent(new CustomEvent('start-recording-from-sidebar'));
    } else {
      sessionStorage.setItem('autoStartRecording', 'true');
      router.push('/');
    }
  }, [pathname, router]);

  // Record was clicked on the corner card.
  useEffect(() => {
    const unlisten = listen('call-prompt-record', () => {
      if (!isRecording) startRecording();
    }).catch((error) => {
      console.error('Could not listen for the call prompt', error);
      return () => {};
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [isRecording, startRecording]);

  const neverAskForApp = async () => {
    if (!call) return;
    const { appId, appName } = call;
    setCall(null);
    try {
      await ignoreCallApp(appId, appName);
      toast.success(`Won't ask again for ${appName}`, {
        description: 'You can change this in Settings → Recordings.',
      });
    } catch (error) {
      toast.error('Could not save that choice', { description: String(error) });
    }
  };

  return (
    <Dialog open={call !== null} onOpenChange={(open) => !open && setCall(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="items-center text-center">
          <Mascot size={88} animate className="mb-1" />
          <DialogTitle className="font-display text-xl">Looks like a call started</DialogTitle>
          <DialogDescription className="text-center">
            <span className="font-medium text-brand-ink">{call?.appName}</span> is using your
            microphone. Want {BRAND.productName} to record and transcribe it?
          </DialogDescription>
        </DialogHeader>
        <p className="text-xs text-center text-gray-500">
          Let everyone on the call know you&apos;re recording.
        </p>
        <DialogFooter className="flex-col gap-2 sm:flex-col sm:space-x-0">
          <Button onClick={startRecording} className="w-full">
            <Mic className="w-4 h-4 mr-2" />
            Start recording
          </Button>
          <Button variant="outline" onClick={() => setCall(null)} className="w-full">
            Not now
          </Button>
          <button
            type="button"
            onClick={neverAskForApp}
            className="text-xs text-gray-500 underline-offset-2 hover:underline"
          >
            Don&apos;t ask for {call?.appName}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
