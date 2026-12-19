'use client';

import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { formatDistanceToNow, parseISO } from 'date-fns';
import { HardDrive, Trash2 } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface LastCleanup {
  at: string;
  filesDeleted: number;
  bytesFreed: number;
}

interface StorageOverview {
  audioBytes: number;
  meetingsWithAudio: number;
  oldAudioBytes: number;
  oldAudioMeetings: number;
  olderThanDays: number;
  notesBytes: number;
  modelsBytes: number;
  otherBytes: number;
  recordingsFolder: string;
  settings: { enabled: boolean; keepAudioDays: number; lastCleanup: LastCleanup | null };
}

const DAY_CHOICES = [7, 14, 30, 60, 90, 180, 365];

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

function daysLabel(days: number): string {
  if (days === 365) return '1 year';
  if (days % 30 === 0 && days >= 60) return `${days / 30} months`;
  return `${days} days`;
}

/** Settings row: what uses disk, and removing old meeting audio. */
export function StorageSettings() {
  const [overview, setOverview] = useState<StorageOverview | null>(null);
  const [days, setDays] = useState(30);
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async (olderThanDays?: number) => {
    try {
      const result = await invoke<StorageOverview>('get_storage_overview', { olderThanDays: olderThanDays ?? null });
      setOverview(result);
      setDays(result.olderThanDays);
    } catch (error) {
      console.error('Failed to load storage overview:', error);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const save = async (enabled: boolean, keepAudioDays: number) => {
    setSaving(true);
    try {
      await invoke('set_storage_cleanup', { enabled, keepAudioDays });
      await load(keepAudioDays);
      if (enabled) toast.success(`Audio older than ${daysLabel(keepAudioDays)} will be removed automatically`);
    } catch (error) {
      toast.error('Could not save that', { description: String(error) });
    } finally {
      setSaving(false);
    }
  };

  const changeDays = (value: number) => {
    setDays(value);
    if (overview?.settings.enabled) save(true, value);
    else load(value);
  };

  const removeNow = async () => {
    setDeleting(true);
    try {
      const result = await invoke<LastCleanup>('delete_old_audio', { olderThanDays: days });
      toast.success(result.bytesFreed > 0 ? `Freed ${formatBytes(result.bytesFreed)}` : 'Nothing to remove', {
        description: 'Transcripts, summaries and notes were kept.',
      });
      setConfirmOpen(false);
      await load(days);
    } catch (error) {
      toast.error('Could not remove the audio', { description: String(error) });
    } finally {
      setDeleting(false);
    }
  };

  if (!overview) return null;

  const total = overview.audioBytes + overview.notesBytes + overview.modelsBytes + overview.otherBytes;
  const parts = [
    { label: 'Meeting audio', bytes: overview.audioBytes, color: 'bg-brand-orange' },
    { label: 'Transcripts & notes', bytes: overview.notesBytes, color: 'bg-brand-teal' },
    { label: 'AI models', bytes: overview.modelsBytes, color: 'bg-gray-500' },
    { label: 'Other', bytes: overview.otherBytes, color: 'bg-gray-300' },
  ];
  const last = overview.settings.lastCleanup;

  return (
    <div className="space-y-4 rounded-lg border p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex-1">
          <div className="flex items-center gap-2 font-medium">
            <HardDrive className="h-4 w-4 text-gray-500" />
            Storage
            <span className="text-sm font-normal text-gray-500">· {formatBytes(total)} in all</span>
          </div>
          <div className="text-sm text-gray-600">
            Audio takes the most room. Removing old audio keeps every transcript, summary and note.
          </div>
        </div>
      </div>

      {/* Usage bar */}
      <div>
        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-gray-100">
          {total > 0 &&
            parts.map((part) =>
              part.bytes > 0 ? (
                <div
                  key={part.label}
                  className={part.color}
                  style={{ width: `${Math.max(1, (part.bytes / total) * 100)}%` }}
                  title={`${part.label}: ${formatBytes(part.bytes)}`}
                />
              ) : null,
            )}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600">
          {parts.map((part) => (
            <span key={part.label} className="inline-flex items-center gap-1.5">
              <span className={`h-2 w-2 rounded-full ${part.color}`} />
              {part.label} <span className="font-medium text-gray-800">{formatBytes(part.bytes)}</span>
            </span>
          ))}
        </div>
      </div>

      {/* Automatic cleanup */}
      <div className="flex items-center justify-between gap-4 border-t pt-3">
        <div className="flex-1 text-sm">
          <div className="font-medium text-gray-900">Remove old audio automatically</div>
          <div className="flex flex-wrap items-center gap-1.5 text-gray-600">
            Keep audio for
            <select
              value={days}
              disabled={saving}
              onChange={(event) => changeDays(Number(event.target.value))}
              className="rounded-md border border-gray-300 bg-white px-1.5 py-0.5 text-sm text-gray-800 focus:border-brand-teal focus:outline-none"
              aria-label="Keep audio for"
            >
              {DAY_CHOICES.map((choice) => (
                <option key={choice} value={choice}>
                  {daysLabel(choice)}
                </option>
              ))}
            </select>
            then remove it.
          </div>
        </div>
        <Switch
          checked={overview.settings.enabled}
          disabled={saving}
          onCheckedChange={(enabled) => save(enabled, days)}
          aria-label="Remove old audio automatically"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-gray-50 px-3 py-2 text-sm">
        <span className="text-gray-700">
          {overview.oldAudioMeetings > 0
            ? `${overview.oldAudioMeetings} meeting${overview.oldAudioMeetings === 1 ? ' has' : 's have'} audio older than ${daysLabel(days)} (${formatBytes(overview.oldAudioBytes)}).`
            : `No audio older than ${daysLabel(days)}.`}
          {last && (
            <span className="block text-xs text-gray-500">
              Last cleanup {formatDistanceToNow(parseISO(last.at), { addSuffix: true })}: freed {formatBytes(last.bytesFreed)}.
            </span>
          )}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={overview.oldAudioMeetings === 0}
          onClick={() => setConfirmOpen(true)}
        >
          <Trash2 />
          Remove now
        </Button>
      </div>

      <Dialog open={confirmOpen} onOpenChange={(open) => !deleting && setConfirmOpen(open)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Remove old audio?</DialogTitle>
            <DialogDescription>
              This deletes the audio of {overview.oldAudioMeetings} meeting
              {overview.oldAudioMeetings === 1 ? '' : 's'} older than {daysLabel(days)} and frees about{' '}
              {formatBytes(overview.oldAudioBytes)}. Their transcripts, summaries and notes stay. You won&apos;t be
              able to transcribe those meetings again. This can&apos;t be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={removeNow} disabled={deleting}>
              {deleting ? 'Removing…' : 'Remove audio'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
