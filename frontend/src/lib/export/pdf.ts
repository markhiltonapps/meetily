/**
 * Branded PDF of a meeting: header with the atom mark and wordmark, the
 * title and meeting details, the summary, bookmarked moments and (when
 * asked for) the transcript, with "Made with …" and page numbers below.
 * Uses the brand fonts (Outfit and Space Mono) bundled in public/fonts.
 */
import type { Content, ContentTable, CustomTableLayout, TDocumentDefinitions, TFontDictionary } from 'pdfmake/interfaces';
import { BRAND } from '@/lib/brand';
import { Block, Inline, ListItem, markdownToBlocks } from './markdown-blocks';
import {
  BRAND_MARK_SVG,
  DOC_COLORS as C,
  ExportMeeting,
  FOOTER_TEXT,
  durationLabel,
  loadFont,
  meetingDateLabel,
  withoutRepeatedTitle,
} from './meeting-document';

const MARGIN_X = 54;

// Outfit covers Latin scripts. For other scripts the PDF falls back to
// Roboto (also Greek and Cyrillic); emoji are left out, PDFs can't show them.
const OUTSIDE_LATIN = /[^\u0000-\u024F\u1E00-\u1EFF\u2000-\u206F\u20A0-\u20CF\u2100-\u214F\u2190-\u21FF\u2212\u2022]/;
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{20E3}]/gu;

const clean = (text: string) => text.replace(EMOJI, '').replace(/\t/g, '    ');

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** US and a few neighbours print on Letter, everyone else on A4. */
function pageSize(): 'LETTER' | 'A4' {
  const lang = typeof navigator !== 'undefined' ? navigator.language : 'en-US';
  return /^(en-(US|CA|PH)|es-(US|MX)|fr-CA)$/i.test(lang) ? 'LETTER' : 'A4';
}

const runs = (inlines: Inline[]) =>
  inlines.map((inline) => ({
    text: clean(inline.text),
    bold: inline.bold || undefined,
    italics: inline.italic || undefined,
    decoration: inline.strike ? ('lineThrough' as const) : inline.link ? ('underline' as const) : undefined,
    font: inline.code ? 'Mono' : undefined,
    fontSize: inline.code ? 9 : undefined,
    background: inline.code ? C.plate : undefined,
    link: inline.link,
    color: inline.link ? C.tealInk : undefined,
  }));

const checkbox = (checked: boolean) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><rect x="0.6" y="0.6" width="8.8" height="8.8" rx="2" fill="${checked ? C.teal : 'none'}" stroke="${checked ? C.teal : C.muted}" stroke-width="1"/>${checked ? '<path d="M2.6 5.2 L4.3 6.9 L7.5 3.3" stroke="#FFFFFF" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>' : ''}</svg>`;

const BRAND_TABLE: CustomTableLayout = {
  hLineWidth: (i, node) => (i === 0 || i === node.table.body.length ? 0.75 : 0.5),
  vLineWidth: () => 0,
  hLineColor: () => C.border,
  paddingLeft: () => 6,
  paddingRight: () => 6,
  paddingTop: () => 4,
  paddingBottom: () => 4,
};

function listContent(items: ListItem[], ordered: boolean, start: number, width: number): Content {
  const isTasks = items.some((item) => item.checked !== undefined);
  if (isTasks) {
    return {
      stack: items.map((item) => ({
        stack: [
          {
            columns: [
              item.checked === undefined
                ? { text: '•', width: 10, color: C.teal }
                : { svg: checkbox(item.checked), width: 10, margin: [0, 2.5, 0, 0] },
              {
                text: runs(item.inlines),
                color: item.checked ? C.muted : C.ink,
                decoration: item.checked ? 'lineThrough' : undefined,
              },
            ],
            columnGap: 6,
          },
          ...(item.children.length ? [{ stack: blocksContent(item.children, width - 16), margin: [16, 2, 0, 0] }] : []),
        ],
        margin: [0, 1.5, 0, 1.5],
      })) as Content[],
      margin: [0, 0, 0, 6],
    } as Content;
  }
  const entries = items.map((item) =>
    item.children.length
      ? { stack: [{ text: runs(item.inlines) }, ...blocksContent(item.children, width - 16)] }
      : { text: runs(item.inlines) }
  );
  return ordered
    ? ({ ol: entries, start, markerColor: C.tealInk, margin: [0, 0, 0, 6] } as Content)
    : ({ ul: entries, markerColor: C.teal, margin: [0, 0, 0, 6] } as Content);
}

function blocksContent(blocks: Block[], width: number): Content[] {
  return blocks.map((block): Content => {
    switch (block.kind) {
      case 'heading':
        return { text: runs(block.inlines), style: block.level <= 1 ? 'h1' : block.level === 2 ? 'h2' : 'h3' };
      case 'paragraph':
        return { text: runs(block.inlines), margin: [0, 0, 0, 6] };
      case 'list':
        return listContent(block.items, block.ordered, block.start, width);
      case 'table': {
        const columns = Math.max(block.header.length, ...block.rows.map((row) => row.length), 1);
        const pad = <T,>(cells: T[], empty: T) => [...cells, ...Array(Math.max(0, columns - cells.length)).fill(empty)];
        const table: ContentTable = {
          table: {
            headerRows: 1,
            widths: Array(columns).fill('*'),
            body: [
              pad(block.header, [] as Inline[]).map((cell) => ({
                text: runs(cell),
                bold: true,
                color: C.cream,
                fillColor: C.tealInk,
                fontSize: 9.5,
              })),
              ...block.rows.map((row, r) =>
                pad(row, [] as Inline[]).map((cell) => ({
                  text: runs(cell),
                  fontSize: 9.5,
                  fillColor: r % 2 ? C.plate : undefined,
                }))
              ),
            ],
          },
          layout: BRAND_TABLE,
          margin: [0, 2, 0, 10],
        };
        return table;
      }
      case 'quote':
        return {
          table: { widths: ['*'], body: [[{ stack: blocksContent(block.blocks, width - 16), margin: [4, 2, 0, 0] }]] },
          layout: {
            vLineWidth: (i) => (i === 0 ? 3 : 0),
            hLineWidth: () => 0,
            vLineColor: () => C.orange,
            paddingLeft: () => 8,
          },
          color: C.retro,
          margin: [0, 2, 0, 8],
        };
      case 'code':
        return {
          table: { widths: ['*'], body: [[{ text: clean(block.text), font: 'Mono', fontSize: 8.5, fillColor: C.plate, margin: [4, 4, 4, 4] }]] },
          layout: 'noBorders',
          margin: [0, 2, 0, 8],
        };
      case 'rule':
        return {
          canvas: [{ type: 'line', x1: 0, y1: 0, x2: width, y2: 0, lineWidth: 0.75, lineColor: C.border }],
          margin: [0, 6, 0, 10],
        };
    }
  });
}

const sectionTitle = (text: string): Content => ({ text, style: 'h2', margin: [0, 18, 0, 6] });

const metaCell = (label: string, value: string): Content => ({
  stack: [
    { text: label, font: 'Mono', bold: true, fontSize: 7, color: C.tealInk, characterSpacing: 1 },
    { text: value, fontSize: 10.5, margin: [0, 2, 0, 0] },
  ],
});

export async function buildPdf(meeting: ExportMeeting): Promise<Uint8Array> {
  const pdfMakeModule = await import('pdfmake/build/pdfmake');
  const pdfMake = ((pdfMakeModule as { default?: unknown }).default ?? pdfMakeModule) as typeof import('pdfmake/build/pdfmake');

  const summary = withoutRepeatedTitle(meeting.summaryMarkdown, meeting.title);
  const allText = [
    meeting.title,
    summary,
    ...meeting.bookmarks.map((b) => `${b.note ?? ''} ${b.line ?? ''}`),
    ...(meeting.transcript ?? []).map((line) => line.text),
  ].join('\n');
  const wideScript = OUTSIDE_LATIN.test(allText.replace(EMOJI, ''));

  const vfs: Record<string, string> = {};
  const files = ['Outfit-Regular.ttf', 'Outfit-Bold.ttf', 'SpaceMono-Regular.ttf', 'SpaceMono-Bold.ttf'];
  const loaded = await Promise.all(files.map(loadFont));
  files.forEach((file, i) => (vfs[file] = toBase64(loaded[i])));
  const fonts: TFontDictionary = {
    Body: { normal: 'Outfit-Regular.ttf', bold: 'Outfit-Bold.ttf', italics: 'Outfit-Regular.ttf', bolditalics: 'Outfit-Bold.ttf' },
    Mono: { normal: 'SpaceMono-Regular.ttf', bold: 'SpaceMono-Bold.ttf', italics: 'SpaceMono-Regular.ttf', bolditalics: 'SpaceMono-Bold.ttf' },
  };
  if (wideScript) {
    const roboto = (await import('pdfmake/build/vfs_fonts')) as unknown as { default?: Record<string, string> } & Record<string, string>;
    Object.assign(vfs, roboto.default ?? roboto);
    fonts.Body = { normal: 'Roboto-Regular.ttf', bold: 'Roboto-Medium.ttf', italics: 'Roboto-Italic.ttf', bolditalics: 'Roboto-MediumItalic.ttf' };
  }

  const size = pageSize();
  const contentWidth = (size === 'LETTER' ? 612 : 595.28) - MARGIN_X * 2;
  const blocks = markdownToBlocks(summary);
  const duration = durationLabel(meeting.durationSeconds);
  const bookmarkCount = meeting.bookmarks.length;

  const content: Content[] = [
    { text: 'MEETING NOTES', font: 'Mono', bold: true, fontSize: 8, color: C.tealInk, characterSpacing: 1.5 },
    { text: clean(meeting.title || 'Meeting notes'), style: 'title' },
    { canvas: [{ type: 'rect', x: 0, y: 0, w: 36, h: 3, color: C.orange }], margin: [0, 4, 0, 12] },
    {
      table: {
        widths: ['*', ...(duration ? ['auto'] : []), ...(bookmarkCount ? ['auto'] : [])],
        body: [
          [
            metaCell('DATE', meetingDateLabel(meeting.createdAt) || '—'),
            ...(duration ? [metaCell('LENGTH', duration)] : []),
            ...(bookmarkCount ? [metaCell('BOOKMARKS', String(bookmarkCount))] : []),
          ],
        ],
      },
      layout: {
        hLineWidth: () => 0,
        vLineWidth: () => 0,
        fillColor: () => C.plate,
        paddingLeft: () => 10,
        paddingRight: () => 14,
        paddingTop: () => 8,
        paddingBottom: () => 8,
      },
      margin: [0, 0, 0, 16],
    },
    ...(blocks.length
      ? blocksContent(blocks, contentWidth)
      : [{ text: 'No summary has been written for this meeting yet.', color: C.muted, italics: true } as Content]),
  ];

  if (meeting.bookmarks.length) {
    content.push(sectionTitle('Bookmarked moments'), {
      table: {
        widths: [44, '*'],
        body: meeting.bookmarks.map((bookmark) => [
          { text: bookmark.time, font: 'Mono', bold: true, fontSize: 8.5, color: C.orange, margin: [0, 1, 0, 0] },
          {
            stack: [
              ...(bookmark.note ? [{ text: clean(bookmark.note), bold: true }] : []),
              ...(bookmark.line ? [{ text: clean(bookmark.line), color: C.retro, fontSize: 9.5 }] : []),
              ...(!bookmark.note && !bookmark.line ? [{ text: 'Bookmarked', color: C.muted }] : []),
            ],
          },
        ]),
      },
      layout: { ...BRAND_TABLE, fillColor: () => C.mustardWash, hLineColor: () => C.mustard },
      margin: [0, 0, 0, 8],
    });
  }

  if (meeting.transcript?.length) {
    content.push(
      { text: 'Transcript', style: 'h2', pageBreak: 'before', margin: [0, 0, 0, 8] },
      {
        table: {
          widths: [44, '*'],
          body: meeting.transcript.map((line) => [
            { text: line.time, font: 'Mono', fontSize: 7.5, color: line.bookmarked ? C.orange : C.muted, bold: !!line.bookmarked, margin: [0, 1.5, 0, 0] },
            { text: clean(line.text), fontSize: 9.5 },
          ]),
        },
        layout: {
          hLineWidth: () => 0,
          vLineWidth: () => 0,
          fillColor: (row) => (meeting.transcript?.[row]?.bookmarked ? C.mustardWash : null),
          paddingLeft: () => 4,
          paddingRight: () => 4,
          paddingTop: () => 2,
          paddingBottom: () => 2,
        },
      }
    );
  }

  const title = clean(meeting.title || 'Meeting notes');
  const definition: TDocumentDefinitions = {
    pageSize: size,
    pageMargins: [MARGIN_X, 70, MARGIN_X, 56],
    info: { title, author: BRAND.productName, creator: BRAND.productName, producer: BRAND.productName },
    header: (page) => ({
      margin: [MARGIN_X, 26, MARGIN_X, 0],
      columns: [
        { svg: BRAND_MARK_SVG, width: 13, height: 13 },
        {
          width: 'auto',
          text: [
            { text: BRAND.wordmarkPrefix },
            { text: '_', color: C.orange },
            { text: BRAND.wordmarkSuffix },
          ],
          font: 'Mono',
          bold: true,
          fontSize: 9,
          margin: [5, 1.5, 0, 0],
        },
        { text: page > 1 ? title : '', alignment: 'right', fontSize: 8, color: C.muted, margin: [12, 2.5, 0, 0] },
      ],
    }),
    background: (_page, pageSizeInfo) => ({
      canvas: [
        { type: 'line', x1: MARGIN_X, y1: 48, x2: pageSizeInfo.width - MARGIN_X, y2: 48, lineWidth: 1, lineColor: C.teal },
      ],
    }),
    footer: (current, count) => ({
      margin: [MARGIN_X, 18, MARGIN_X, 0],
      columns: [
        { text: FOOTER_TEXT, fontSize: 7.5, color: C.muted },
        { text: `Page ${current} of ${count}`, alignment: 'right', fontSize: 7.5, color: C.muted },
      ],
    }),
    content,
    defaultStyle: { font: 'Body', fontSize: 10.5, lineHeight: 1.3, color: C.ink },
    styles: {
      title: { fontSize: 24, bold: true, lineHeight: 1.1, margin: [0, 4, 0, 0] },
      h1: { fontSize: 16, bold: true, margin: [0, 12, 0, 5] },
      h2: { fontSize: 13, bold: true, color: C.tealInk, margin: [0, 12, 0, 4] },
      h3: { fontSize: 11.5, bold: true, margin: [0, 8, 0, 3] },
    },
  };

  return new Promise<Uint8Array>((resolve, reject) => {
    try {
      pdfMake.createPdf(definition, undefined, fonts, vfs).getBuffer((buffer) => resolve(new Uint8Array(buffer)));
    } catch (error) {
      reject(error);
    }
  });
}
