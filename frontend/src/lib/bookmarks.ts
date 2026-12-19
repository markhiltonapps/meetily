/**
 * Bookmarks: moments the person marked as important while recording.
 *
 * The Rust side stores them next to the recording (bookmarks.json in the
 * meeting folder). Times are seconds from the start of the recording, the
 * same clock as a transcript's `audio_start_time`.
 *
 * Used by the Bookmark button (RecordingControls), the live and saved
 * transcript views (highlighted lines) and summary generation (bookmarked
 * lines are flagged so the summary covers them).
 */
import { useEffect, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';

export interface Bookmark {
  atSeconds: number;
  createdAt: string;
  note?: string;
}

export const BOOKMARK_MARK = '⭐';

/** mm:ss, or h:mm:ss for long recordings. */
export function formatBookmarkTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = (total % 60).toString().padStart(2, '0');
  return h > 0 ? `${h}:${m.toString().padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export const addBookmark = (note?: string) => invoke<Bookmark>('add_bookmark', { note: note ?? null });

export async function getMeetingBookmarks(meetingId: string): Promise<Bookmark[]> {
  try {
    return (await invoke<Bookmark[]>('get_meeting_bookmarks', { meetingId })) ?? [];
  } catch (error) {
    console.warn('Could not load bookmarks:', error);
    return [];
  }
}

export const deleteMeetingBookmark = (meetingId: string, atSeconds: number) =>
  invoke<Bookmark[]>('delete_meeting_bookmark', { meetingId, atSeconds });

/**
 * The transcript line each bookmark points at: the one being spoken when it
 * was pressed (the last line that started at or before the bookmark), or the
 * first line for a bookmark made before anything was said. Returns line id
 * -> bookmark; when two bookmarks land on one line, the one with a note wins.
 */
export function bookmarkTargets<B extends { atSeconds: number; note?: string }>(
  segments: { id: string; timestamp: number }[],
  bookmarks: B[]
): Map<string, B> {
  const targets = new Map<string, B>();
  if (!segments.length || !bookmarks.length) return targets;
  const sorted = [...segments].sort((a, b) => a.timestamp - b.timestamp);
  for (const bookmark of bookmarks) {
    let lo = 0;
    let hi = sorted.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].timestamp <= bookmark.atSeconds) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const id = sorted[found].id;
    if (!targets.has(id) || (!targets.get(id)?.note && bookmark.note)) targets.set(id, bookmark);
  }
  return targets;
}

/**
 * Flag bookmarked lines in the transcript text sent for a summary, with a
 * note at the top asking the summary to cover them. Unchanged when there
 * are no bookmarks.
 */
export function markBookmarkedLines(
  lines: { id: string; timestamp: number; text: string }[],
  bookmarks: Bookmark[]
): string[] {
  const texts = lines.map((line) => line.text);
  if (!bookmarks.length || !lines.length) return texts;
  const targets = bookmarkTargets(lines, bookmarks);
  const body = lines.map((line) => {
    const bookmark = targets.get(line.id);
    if (!bookmark) return line.text;
    return `${BOOKMARK_MARK} BOOKMARKED${bookmark.note ? ` (${bookmark.note})` : ''}: ${line.text}`;
  });
  return [
    `(The person who recorded this meeting bookmarked the lines marked "${BOOKMARK_MARK} BOOKMARKED" as important moments. Make sure the summary covers each of them.)`,
    ...body,
  ];
}

// ---------------------------------------------------------------------------
// Live bookmarks of the running recording, shared by every component.

let live: Bookmark[] = [];
const subscribers = new Set<() => void>();
let unlisten: (() => void) | null = null;
let listening = false;

function setLive(next: Bookmark[]) {
  live = next;
  subscribers.forEach((notify) => notify());
}

function startListening() {
  if (listening) return;
  listening = true;
  listen<Bookmark>('bookmark-added', (event) => {
    const bookmark = event.payload;
    const others = live.filter((b) => Math.abs(b.atSeconds - bookmark.atSeconds) >= 3);
    const isNew = others.length === live.length;
    setLive([...others, bookmark].sort((a, b) => a.atSeconds - b.atSeconds));
    if (isNew) {
      toast.success(`Bookmarked at ${formatBookmarkTime(bookmark.atSeconds)}`, {
        description: 'This moment is highlighted in the transcript and will be in the summary.',
        duration: 2500,
      });
    }
  })
    .then((stop) => {
      unlisten = stop;
    })
    .catch(() => {
      listening = false;
    });
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  startListening();
  return () => {
    subscribers.delete(notify);
    if (subscribers.size === 0 && unlisten) {
      unlisten();
      unlisten = null;
      listening = false;
    }
  };
}

const EMPTY: Bookmark[] = [];

/** Bookmarks of the recording running now. Reloaded when a recording starts. */
export function useLiveBookmarks(isRecording: boolean): Bookmark[] {
  const bookmarks = useSyncExternalStore(subscribe, () => live, () => EMPTY);
  useEffect(() => {
    if (!isRecording) return;
    invoke<Bookmark[]>('get_current_bookmarks')
      .then((current) => setLive(current ?? []))
      .catch(() => setLive([]));
  }, [isRecording]);
  return isRecording ? bookmarks : EMPTY;
}
