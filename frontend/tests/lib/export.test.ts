import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { markdownToBlocks, plainText } from '../../src/lib/export/markdown-blocks';
import {
  collectExportMeeting,
  exportFileName,
  withoutRepeatedTitle,
  type ExportMeeting,
} from '../../src/lib/export/meeting-document';

// Synthetic meeting content only.
const SUMMARY = `# Acme pricing call

## Key decisions
- Price set at **$49** per seat
  - Annual plans get 10% off
1. First
2. Second

## Action items
- [ ] Sam updates the pricing page
- [x] Send the deck

| Owner | Task | Due |
| --- | --- | --- |
| Sam | Pricing page | Friday |

> Keep it simple.
`;

const transcripts = [
  { text: 'Okay, pricing for Acme.', timestamp: '10:00:00', audio_start_time: 0, audio_end_time: 9 },
  { text: 'I think 49 dollars per seat works.', timestamp: '10:00:10', audio_start_time: 10, audio_end_time: 19 },
  { text: 'Sam, update the page by Friday?', timestamp: '10:00:20', audio_start_time: 20, audio_end_time: 28.4 },
];

describe('export markdown', () => {
  test('reads headings, nested lists, tick boxes, tables and quotes', () => {
    const blocks = markdownToBlocks(SUMMARY);
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'heading', 'list', 'list', 'heading', 'list', 'table', 'quote']);
    const bullets = blocks[2];
    if (bullets.kind !== 'list') throw new Error('expected a list');
    expect(bullets.items[0].inlines).toEqual([{ text: 'Price set at ' }, { text: '$49', bold: true }, { text: ' per seat' }]);
    expect(bullets.items[0].children[0].kind).toBe('list');
    const tasks = blocks[5];
    if (tasks.kind !== 'list') throw new Error('expected a list');
    expect(tasks.items.map((item) => item.checked)).toEqual([false, true]);
    expect(plainText(tasks.items[0].inlines)).toBe('Sam updates the pricing page');
    const table = blocks[6];
    if (table.kind !== 'table') throw new Error('expected a table');
    expect(table.header.map(plainText)).toEqual(['Owner', 'Task', 'Due']);
    expect(table.rows[0].map(plainText)).toEqual(['Sam', 'Pricing page', 'Friday']);
  });

  test('drops a first heading that repeats the title', () => {
    expect(withoutRepeatedTitle(SUMMARY, 'Acme pricing call').trimStart().startsWith('## Key decisions')).toBe(true);
    expect(withoutRepeatedTitle('# Something else\ntext', 'Acme')).toBe('# Something else\ntext');
  });

  test('makes safe, dated file names', () => {
    const date = new Date(2026, 11, 19, 13, 12).toISOString();
    expect(exportFileName('Acme: pricing / Q1?', date, 'pdf')).toBe('Acme pricing Q1 - 2026-12-19.pdf');
    expect(exportFileName('', date, 'docx')).toBe('Meeting notes - 2026-12-19.docx');
  });

  test('collects bookmarks with what was said, the length and the transcript', () => {
    const meeting = collectExportMeeting({
      title: 'Acme pricing call',
      createdAt: '2026-12-19T13:12:00Z',
      summaryMarkdown: SUMMARY,
      transcripts,
      bookmarks: [{ atSeconds: 12, createdAt: '2026-12-19T13:12:12Z', note: 'price agreed' }],
      includeTranscript: true,
    });
    expect(meeting.durationSeconds).toBe(28.4);
    expect(meeting.bookmarks).toEqual([{ time: '0:12', note: 'price agreed', line: 'I think 49 dollars per seat works.' }]);
    expect(meeting.transcript?.map((line) => [line.time, !!line.bookmarked])).toEqual([
      ['[00:00]', false],
      ['[00:10]', true],
      ['[00:20]', false],
    ]);
    expect(collectExportMeeting({ ...meetingInput(), includeTranscript: false }).transcript).toBeUndefined();
  });
});

const meetingInput = () => ({
  title: 'Acme pricing call',
  createdAt: '2026-12-19T13:12:00Z',
  summaryMarkdown: SUMMARY,
  transcripts,
  bookmarks: [{ atSeconds: 12, createdAt: '2026-12-19T13:12:12Z', note: 'price agreed' }],
  includeTranscript: true,
});

/** Minimal zip reader (central directory, stored or deflated entries). */
function unzip(bytes: Uint8Array): Record<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files: Record<string, Uint8Array> = {};
  for (let i = 0; i < count; i++) {
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    const offset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.slice(at + 46, at + 46 + nameLength));
    const dataStart = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    const data = bytes.slice(dataStart, dataStart + size);
    files[name] = method === 8 ? new Uint8Array(inflateRawSync(data)) : data;
    at += 46 + nameLength + extra;
  }
  return files;
}

describe('export files', () => {
  const realFetch = globalThis.fetch;
  beforeAll(() => {
    // The app loads the bundled fonts over HTTP; read them from disk here.
    globalThis.fetch = (async (url: string) => {
      const file = String(url).replace(/^\/fonts\/export\//, '');
      const bytes = readFileSync(join(import.meta.dir, '../../public/fonts/export', file));
      return new Response(bytes);
    }) as typeof fetch;
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const meeting: ExportMeeting = collectExportMeeting(meetingInput());

  test('Word file holds the title, summary, bookmarks and embedded brand fonts', async () => {
    const { buildDocx } = await import('../../src/lib/export/docx');
    const bytes = await buildDocx(meeting);
    expect(String.fromCharCode(bytes[0], bytes[1])).toBe('PK'); // a .docx is a zip
    const files = unzip(bytes);
    const body = new TextDecoder().decode(files['word/document.xml']);
    expect(body).toContain('Acme pricing call');
    expect(body).toContain('Key decisions');
    expect(body).toContain('Bookmarked moments');
    expect(body).toContain('price agreed');
    expect(body).toContain('w14:checkbox');
    expect(Object.keys(files).some((name) => name.startsWith('word/fonts/'))).toBe(true);
  });

  test('PDF is a real PDF', async () => {
    const { buildPdf } = await import('../../src/lib/export/pdf');
    const bytes = await buildPdf(meeting);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    expect(bytes.length).toBeGreaterThan(5000);
  });
});
