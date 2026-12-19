'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { FileText, FileType, Loader2 } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { getMeetingBookmarks } from '@/lib/bookmarks';
import type { Transcript } from '@/types';
import {
  ExportFormat,
  buildExport,
  collectExportMeeting,
  exportFileName,
  openExportFile,
  saveExport,
  showInFolder,
} from '@/lib/export/meeting-document';

const FORMAT_KEY = 'neato.exportFormat';

const FORMATS: { id: ExportFormat; label: string; hint: string; Icon: typeof FileText }[] = [
  { id: 'pdf', label: 'PDF', hint: 'Best for sharing and printing', Icon: FileText },
  { id: 'docx', label: 'Word', hint: 'Best for editing', Icon: FileType },
];

interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meeting: { id: string; title: string; created_at: string };
  meetingTitle: string;
  /** The summary as currently shown, including unsaved edits. */
  getSummaryMarkdown: () => Promise<string>;
}

async function fetchAllTranscripts(meetingId: string): Promise<Transcript[]> {
  const first = await invoke<{ transcripts: Transcript[]; total_count: number }>('api_get_meeting_transcripts', {
    meetingId,
    limit: 1,
    offset: 0,
  });
  if (!first.total_count) return [];
  const all = await invoke<{ transcripts: Transcript[] }>('api_get_meeting_transcripts', {
    meetingId,
    limit: first.total_count,
    offset: 0,
  });
  return all.transcripts;
}

/** Saves the meeting as a branded PDF or Word file in Downloads. */
export function ExportDialog({ open, onOpenChange, meeting, meetingTitle, getSummaryMarkdown }: ExportDialogProps) {
  const [format, setFormat] = useState<ExportFormat>('pdf');
  const [includeTranscript, setIncludeTranscript] = useState(false);
  const [bookmarkCount, setBookmarkCount] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(FORMAT_KEY) : null;
    if (saved === 'pdf' || saved === 'docx') setFormat(saved);
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getMeetingBookmarks(meeting.id).then((list) => !cancelled && setBookmarkCount(list.length));
    return () => {
      cancelled = true;
    };
  }, [open, meeting.id]);

  const choose = (next: ExportFormat) => {
    setFormat(next);
    try {
      localStorage.setItem(FORMAT_KEY, next);
    } catch {
      // Not remembering the choice is fine.
    }
  };

  const runExport = async () => {
    setBusy(true);
    try {
      const title = meetingTitle || meeting.title;
      const [summaryMarkdown, transcripts, bookmarks] = await Promise.all([
        getSummaryMarkdown(),
        fetchAllTranscripts(meeting.id),
        getMeetingBookmarks(meeting.id),
      ]);
      const document = collectExportMeeting({
        title,
        createdAt: meeting.created_at,
        summaryMarkdown,
        transcripts,
        bookmarks,
        includeTranscript,
      });
      const bytes = await buildExport(document, format);
      const path = await saveExport(exportFileName(title, meeting.created_at, format), bytes);
      onOpenChange(false);
      const parts = path.split(/[\\/]/);
      const fileName = parts.pop() ?? path;
      const folder = parts.pop() ?? 'Downloads';
      const folderLabel = /neatoventures/i.test(folder) ? 'the app\'s data folder' : folder;
      toast.success(`${format === 'pdf' ? 'PDF' : 'Word file'} saved to ${folderLabel}`, {
        description: fileName,
        duration: 8000,
        action: {
          label: 'Open',
          onClick: () => openExportFile(path).catch((error) => toast.error(String(error))),
        },
        cancel: {
          label: 'Show in folder',
          onClick: () => showInFolder(path).catch((error) => toast.error(String(error))),
        },
      });
    } catch (error) {
      console.error('Export failed:', error);
      toast.error('Could not export this meeting', { description: String(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Export meeting notes</DialogTitle>
          <DialogDescription>
            A branded copy of the summary{bookmarkCount ? ' and bookmarked moments' : ''}, saved to your Downloads
            folder.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="File type">
          {FORMATS.map(({ id, label, hint, Icon }) => {
            const selected = format === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={busy}
                onClick={() => choose(id)}
                className={`flex flex-col items-start gap-1 rounded-xl border-2 p-3 text-left transition-colors ${
                  selected ? 'border-brand-teal bg-brand-teal/10' : 'border-brand-border hover:border-gray-400'
                }`}
              >
                <Icon className={`h-5 w-5 ${selected ? 'text-brand-teal-ink' : 'text-gray-500'}`} aria-hidden />
                <span className="font-semibold text-gray-900">{label}</span>
                <span className="text-xs text-gray-600">{hint}</span>
              </button>
            );
          })}
        </div>

        <label className="flex items-center justify-between gap-4 rounded-lg border border-brand-border px-3 py-2.5">
          <span>
            <span className="block text-sm font-medium text-gray-900">Include the full transcript</span>
            <span className="block text-xs text-gray-600">Added at the end, with bookmarked lines highlighted.</span>
          </span>
          <Switch checked={includeTranscript} onCheckedChange={setIncludeTranscript} disabled={busy} />
        </label>

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={runExport} disabled={busy}>
            {busy ? (
              <>
                <Loader2 className="animate-spin" />
                Making your {format === 'pdf' ? 'PDF' : 'Word file'}…
              </>
            ) : (
              `Export ${format === 'pdf' ? 'PDF' : 'Word file'}`
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
