'use client';

import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Check, Loader2, Pencil, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';

interface MeetingHeaderProps {
  meetingId: string;
  title: string;
  createdAt?: string;
  /** Called after a new title is saved, so the page and sidebar update. */
  onTitleSaved: (title: string) => void;
}

function formatWhen(createdAt?: string): string | null {
  if (!createdAt) return null;
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  const day = date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${day} · ${time}`;
}

/** Meeting title at the top of the meeting page: click to rename, or let the AI suggest one. */
export function MeetingHeader({ meetingId, title, createdAt, onTitleSaved }: MeetingHeaderProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [suggested, setSuggested] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setDraft(title);
  }, [title, editing]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const startEditing = () => {
    setDraft(title);
    setSuggested(false);
    setEditing(true);
  };

  const cancel = () => {
    setEditing(false);
    setSuggested(false);
    setDraft(title);
  };

  const save = async () => {
    const next = draft.trim();
    if (!next) {
      toast.error('The meeting title can’t be empty');
      return;
    }
    if (next === title) {
      cancel();
      return;
    }
    setSaving(true);
    try {
      await invoke('api_save_meeting_title', { meetingId, title: next });
      onTitleSaved(next);
      setEditing(false);
      setSuggested(false);
      toast.success('Meeting renamed');
    } catch (error) {
      toast.error('Couldn’t rename the meeting', { description: String(error) });
    } finally {
      setSaving(false);
    }
  };

  const suggest = async () => {
    setSuggesting(true);
    try {
      const suggestion = await invoke<string>('api_suggest_meeting_title', { meetingId });
      setDraft(suggestion);
      setSuggested(true);
      setEditing(true);
    } catch (error) {
      toast.error('Couldn’t suggest a title', { description: String(error) });
    } finally {
      setSuggesting(false);
    }
  };

  const when = formatWhen(createdAt);

  return (
    <div className="flex items-start gap-3 border-b border-brand-border bg-brand-cream px-6 py-3">
      <div className="min-w-0 flex-1">
        {editing ? (
          <div className="flex items-center gap-2">
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setSuggested(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void save();
                if (e.key === 'Escape') cancel();
              }}
              maxLength={120}
              aria-label="Meeting title"
              className="min-w-0 flex-1 rounded-md border border-brand-border bg-white px-2 py-1 font-display text-xl font-bold text-brand-ink focus:outline-none focus:ring-2 focus:ring-brand-teal"
            />
            <button
              onClick={() => void save()}
              disabled={saving}
              className="inline-flex h-9 items-center gap-1 rounded-md bg-brand-ink px-3 text-sm font-medium text-brand-cream hover:opacity-90 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              Save
            </button>
            <button
              onClick={cancel}
              className="inline-flex h-9 w-9 items-center justify-center rounded-md text-brand-retro hover:bg-brand-plate"
              aria-label="Cancel renaming"
              title="Cancel"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <button
            onClick={startEditing}
            className="group flex max-w-full items-center gap-2 rounded-md px-1 text-left hover:bg-brand-plate"
            title="Click to rename"
          >
            <h1 className="truncate font-display text-xl font-bold text-brand-ink">{title}</h1>
            <Pencil className="h-4 w-4 flex-shrink-0 text-brand-retro opacity-40 group-hover:opacity-100" />
          </button>
        )}
        <p className="mt-0.5 px-1 text-xs text-brand-retro">
          {suggested ? 'Suggested by AI. Press Enter to keep it, or edit it first.' : when}
        </p>
      </div>
      {!editing && (
        <button
          onClick={() => void suggest()}
          disabled={suggesting}
          className="inline-flex h-9 flex-shrink-0 items-center gap-1.5 rounded-md border border-brand-border bg-white px-3 text-sm font-medium text-brand-ink hover:bg-brand-plate disabled:opacity-60"
          title="Let the AI suggest a title from this meeting"
        >
          {suggesting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4 text-brand-teal-ink" />}
          {suggesting ? 'Thinking…' : 'Suggest title'}
        </button>
      )}
    </div>
  );
}
