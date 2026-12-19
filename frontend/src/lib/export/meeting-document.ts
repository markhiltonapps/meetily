/**
 * Branded meeting exports (PDF and Word).
 *
 * The Export dialog collects an ExportMeeting, `buildExport` turns it into
 * file bytes with pdf.ts or docx.ts (loaded only when needed, they are
 * large), and `saveExport` hands the bytes to the native side, which saves
 * them in the Downloads folder.
 */
import { invoke } from '@tauri-apps/api/core';
import { BRAND } from '@/lib/brand';
import { Bookmark, bookmarkTargets, formatBookmarkTime } from '@/lib/bookmarks';

export type ExportFormat = 'pdf' | 'docx';

export interface ExportLine {
  /** "[mm:ss]" or a clock time for old transcripts. */
  time: string;
  text: string;
  bookmarked?: boolean;
}

export interface ExportBookmark {
  time: string;
  note?: string;
  /** What was being said at that moment. */
  line?: string;
}

export interface ExportMeeting {
  title: string;
  /** ISO date of the meeting. */
  createdAt: string;
  durationSeconds?: number;
  summaryMarkdown: string;
  bookmarks: ExportBookmark[];
  /** Included only when asked for. */
  transcript?: ExportLine[];
}

/** Brand palette for documents (see tailwind.config.js). */
export const DOC_COLORS = {
  ink: '#291A14',
  teal: '#45C4C2',
  tealInk: '#1E6B6B',
  orange: '#F75A33',
  mustard: '#F2C84A',
  mustardWash: '#FDF4D7',
  retro: '#804C37',
  cream: '#F6F5EE',
  plate: '#F0EEE6',
  border: '#CFC2BE',
  muted: '#74625A',
} as const;

/** The atom mark (Lucide "atom", as in the app) as SVG, in brand teal. */
export const BRAND_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${DOC_COLORS.teal}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><path d="M20.2 20.2c2.04-2.03.02-7.36-4.5-11.9-4.54-4.52-9.87-6.54-11.9-4.5-2.04 2.03-.02 7.36 4.5 11.9 4.54 4.52 9.87 6.54 11.9 4.5Z"/><path d="M15.7 15.7c4.52-4.54 6.54-9.87 4.5-11.9-2.03-2.04-7.36-.02-11.9 4.5-4.52 4.54-6.54 9.87-4.5 11.9 2.03 2.04 7.36.02 11.9-4.5Z"/></svg>`;

export const FOOTER_TEXT = `Made with ${BRAND.productName} · ${BRAND.websiteUrl.replace(/^https?:\/\/(www\.)?/, '')}`;

/** "Saturday, December 19, 2026 · 1:12 PM" */
export function meetingDateLabel(createdAt: string): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '';
  const day = date.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${day} · ${time}`;
}

/** "45 min", "1 h 5 min", "28 sec" */
export function durationLabel(seconds?: number): string | undefined {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  if (seconds < 60) return `${Math.round(seconds)} sec`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** A safe file name: "Acme pricing call - 2026-12-19.pdf". */
export function exportFileName(title: string, createdAt: string, format: ExportFormat): string {
  const date = new Date(createdAt);
  const day = Number.isNaN(date.getTime())
    ? ''
    : ` - ${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const name = (title || 'Meeting notes')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/, '');
  return `${name || 'Meeting notes'}${day}.${format}`;
}

/**
 * The summary usually starts with its own "# Title" line. The export shows
 * the meeting title in its header, so a first heading that repeats it (or
 * is the template placeholder) is dropped.
 */
export function withoutRepeatedTitle(markdown: string, title: string): string {
  const match = markdown.match(/^\s*#\s+(.+?)\s*(\n|$)/);
  if (!match) return markdown;
  const heading = match[1].replace(/[*_`]/g, '').trim().toLowerCase();
  const same = heading === title.trim().toLowerCase() || heading === '<add title here>' || heading.startsWith('meeting summary');
  return same ? markdown.slice(match[0].length) : markdown;
}

const fontCache = new Map<string, Promise<Uint8Array>>();

/** One of the brand font files bundled in public/fonts/export. */
export function loadFont(file: string): Promise<Uint8Array> {
  let pending = fontCache.get(file);
  if (!pending) {
    pending = fetch(`/fonts/export/${file}`).then(async (response) => {
      if (!response.ok) throw new Error(`Font ${file} is missing`);
      return new Uint8Array(await response.arrayBuffer());
    });
    pending.catch(() => fontCache.delete(file));
    fontCache.set(file, pending);
  }
  return pending;
}

/** Build the file. The PDF and Word code loads only when first used. */
export async function buildExport(meeting: ExportMeeting, format: ExportFormat): Promise<Uint8Array> {
  if (format === 'pdf') {
    const { buildPdf } = await import('./pdf');
    return buildPdf(meeting);
  }
  const { buildDocx } = await import('./docx');
  return buildDocx(meeting);
}

/** Save the file in the Downloads folder. Returns where it went. */
export const saveExport = (fileName: string, bytes: Uint8Array) =>
  invoke<string>('save_export_file', { fileName, bytes: Array.from(bytes) });

export const openExportFile = (path: string) => invoke<void>('open_export_file', { path });

export const showInFolder = (path: string) => invoke<void>('show_in_folder', { path });

interface TranscriptRow {
  text: string;
  timestamp: string;
  audio_start_time?: number;
  audio_end_time?: number;
}

const transcriptTime = (row: TranscriptRow) => {
  if (row.audio_start_time === undefined) return row.timestamp;
  const total = Math.floor(row.audio_start_time);
  return `[${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}]`;
};

/**
 * Put together what an export shows: the summary, each bookmark with what
 * was said at that moment, the length, and the transcript when asked for.
 */
export function collectExportMeeting(input: {
  title: string;
  createdAt: string;
  summaryMarkdown: string;
  transcripts: TranscriptRow[];
  bookmarks: Bookmark[];
  includeTranscript: boolean;
}): ExportMeeting {
  const lines = input.transcripts.map((row, index) => ({
    id: String(index),
    timestamp: row.audio_start_time ?? Number.NEGATIVE_INFINITY,
    row,
  }));
  const timed = input.transcripts.some((row) => row.audio_start_time !== undefined);
  const targets = timed ? bookmarkTargets(lines, input.bookmarks) : new Map<string, Bookmark>();
  const lineFor = (bookmark: Bookmark) => {
    if (!timed) return undefined;
    const [id] = bookmarkTargets(lines, [bookmark]).keys();
    return id === undefined ? undefined : input.transcripts[Number(id)].text.trim();
  };

  const ends = input.transcripts
    .map((row) => row.audio_end_time ?? row.audio_start_time)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));

  return {
    title: input.title,
    createdAt: input.createdAt,
    durationSeconds: ends.length ? Math.max(...ends) : undefined,
    summaryMarkdown: input.summaryMarkdown,
    bookmarks: input.bookmarks.map((bookmark) => ({
      time: formatBookmarkTime(bookmark.atSeconds),
      note: bookmark.note,
      line: lineFor(bookmark),
    })),
    transcript: input.includeTranscript
      ? lines.map(({ id, row }) => ({ time: transcriptTime(row), text: row.text.trim(), bookmarked: targets.has(id) }))
      : undefined,
  };
}
