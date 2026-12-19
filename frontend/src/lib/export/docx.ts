/**
 * Branded Word document of a meeting, with the same content as the PDF:
 * header with the atom mark and wordmark, title and meeting details, the
 * summary (real Word headings, lists, tick boxes and tables, so it stays
 * easy to edit), bookmarked moments and optionally the transcript. The
 * brand fonts are embedded, so it looks right on computers without them.
 */
import {
  AlignmentType,
  BorderStyle,
  CheckBox,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  LineRuleType,
  Packer,
  PageNumber,
  Paragraph,
  ParagraphChild,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TabStopPosition,
  TabStopType,
  TextRun,
  WidthType,
} from 'docx';
import { BRAND } from '@/lib/brand';
import { Block, Inline, ListItem, markdownToBlocks } from './markdown-blocks';
import {
  BRAND_MARK_SVG,
  DOC_COLORS,
  ExportMeeting,
  FOOTER_TEXT,
  durationLabel,
  loadFont,
  meetingDateLabel,
  withoutRepeatedTitle,
} from './meeting-document';

const hex = (color: string) => color.replace('#', '').toUpperCase();
const C = Object.fromEntries(Object.entries(DOC_COLORS).map(([key, value]) => [key, hex(value)])) as Record<
  keyof typeof DOC_COLORS,
  string
>;
const BODY = 'Outfit';
const MONO = 'Space Mono';

/** The atom mark as a small PNG for the page header (Word needs a bitmap). */
async function brandMarkPng(): Promise<Uint8Array | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  try {
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(BRAND_MARK_SVG)}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 96;
    canvas.getContext('2d')?.drawImage(image, 0, 0, 96, 96);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

function runs(inlines: Inline[], base: { size?: number; color?: string; bold?: boolean } = {}): ParagraphChild[] {
  return inlines.flatMap((inline): ParagraphChild[] => {
    const parts = inline.text.split('\n');
    const pieces = parts.map(
      (text, i) =>
        new TextRun({
          text,
          break: i > 0 ? 1 : undefined,
          bold: inline.bold || base.bold || undefined,
          italics: inline.italic || undefined,
          strike: inline.strike || undefined,
          font: inline.code ? MONO : undefined,
          size: inline.code ? 18 : base.size,
          color: inline.link ? C.tealInk : base.color,
          underline: inline.link ? {} : undefined,
          shading: inline.code ? { type: ShadingType.CLEAR, fill: C.plate, color: 'auto' } : undefined,
        })
    );
    return inline.link ? [new ExternalHyperlink({ link: inline.link, children: pieces })] : pieces;
  });
}

/** Ordered lists each restart at their own number. */
let orderedInstance = 0;

function listParagraphs(items: ListItem[], ordered: boolean, level: number): (Paragraph | Table)[] {
  const instance = ++orderedInstance;
  return items.flatMap((item) => {
    const isTask = item.checked !== undefined;
    const paragraph = new Paragraph({
      children: isTask
        ? [
            new CheckBox({ checked: !!item.checked }),
            new TextRun({ text: ' ' }),
            ...runs(item.inlines, { color: item.checked ? C.muted : undefined }),
          ]
        : runs(item.inlines),
      numbering: isTask
        ? undefined
        : ordered
          ? { reference: 'numbers', level, instance }
          : { reference: 'bullets', level },
      indent: isTask ? { left: 360 + level * 360 } : undefined,
      spacing: { after: 60 },
    });
    return [paragraph, ...blockElements(item.children, level + 1)];
  });
}

function blockElements(blocks: Block[], listLevel = 0): (Paragraph | Table)[] {
  return blocks.flatMap((block): (Paragraph | Table)[] => {
    switch (block.kind) {
      case 'heading':
        return [
          new Paragraph({
            heading:
              block.level <= 1 ? HeadingLevel.HEADING_1 : block.level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3,
            children: runs(block.inlines),
          }),
        ];
      case 'paragraph':
        return [new Paragraph({ children: runs(block.inlines) })];
      case 'list':
        return listParagraphs(block.items, block.ordered, Math.min(listLevel, 3));
      case 'table': {
        const columns = Math.max(block.header.length, ...block.rows.map((row) => row.length), 1);
        const cells = (row: Inline[][], header: boolean, striped: boolean) =>
          Array.from({ length: columns }, (_, i) =>
            new TableCell({
              children: [
                new Paragraph({
                  children: runs(row[i] ?? [], header ? { bold: true, color: C.cream, size: 19 } : { size: 19 }),
                  spacing: { after: 0 },
                }),
              ],
              shading: header
                ? { type: ShadingType.CLEAR, fill: C.tealInk, color: 'auto' }
                : striped
                  ? { type: ShadingType.CLEAR, fill: C.plate, color: 'auto' }
                  : undefined,
              margins: { top: 60, bottom: 60, left: 100, right: 100 },
            })
          );
        const line = { style: BorderStyle.SINGLE, size: 4, color: C.border };
        const none = { style: BorderStyle.NONE, size: 0, color: 'auto' };
        return [
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            borders: { top: line, bottom: line, insideHorizontal: line, left: none, right: none, insideVertical: none },
            rows: [
              new TableRow({ tableHeader: true, children: cells(block.header, true, false) }),
              ...block.rows.map((row, r) => new TableRow({ children: cells(row, false, r % 2 === 1) })),
            ],
          }),
          new Paragraph({ children: [], spacing: { after: 60 } }),
        ];
      }
      case 'quote':
        // Text in a quote gets an orange bar on the left; anything else
        // (lists, tables) is shown as usual.
        return block.blocks.flatMap((inner) =>
          inner.kind === 'paragraph' || inner.kind === 'heading'
            ? [
                new Paragraph({
                  children: runs(inner.inlines, { color: C.retro, bold: inner.kind === 'heading' }),
                  indent: { left: 240 },
                  border: { left: { style: BorderStyle.SINGLE, size: 18, color: C.orange, space: 8 } },
                }),
              ]
            : blockElements([inner], listLevel)
        );
      case 'code':
        return block.text.split('\n').map(
          (line) =>
            new Paragraph({
              children: [new TextRun({ text: line || ' ', font: MONO, size: 17 })],
              shading: { type: ShadingType.CLEAR, fill: C.plate, color: 'auto' },
              spacing: { after: 0 },
            })
        );
      case 'rule':
        return [
          new Paragraph({
            children: [],
            border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: C.border, space: 1 } },
          }),
        ];
    }
  });
}

function metaLine(label: string, value: string): TextRun[] {
  return [
    new TextRun({ text: `${label}  `, font: MONO, bold: true, size: 15, color: C.tealInk }),
    new TextRun({ text: value, size: 21 }),
  ];
}

export async function buildDocx(meeting: ExportMeeting): Promise<Uint8Array> {
  orderedInstance = 0;
  const [regular, bold, monoRegular, monoBold, mark] = await Promise.all([
    loadFont('Outfit-Regular.ttf'),
    loadFont('Outfit-Bold.ttf'),
    loadFont('SpaceMono-Regular.ttf'),
    loadFont('SpaceMono-Bold.ttf'),
    brandMarkPng(),
  ]);

  const summary = withoutRepeatedTitle(meeting.summaryMarkdown, meeting.title);
  const blocks = markdownToBlocks(summary);
  const duration = durationLabel(meeting.durationSeconds);
  const title = meeting.title || 'Meeting notes';
  const letter = typeof navigator === 'undefined' || /^(en-(US|CA|PH)|es-(US|MX)|fr-CA)$/i.test(navigator.language);

  const meta: TextRun[] = [
    ...metaLine('DATE', meetingDateLabel(meeting.createdAt) || '—'),
    ...(duration ? [new TextRun({ text: '      ' }), ...metaLine('LENGTH', duration)] : []),
    ...(meeting.bookmarks.length
      ? [new TextRun({ text: '      ' }), ...metaLine('BOOKMARKS', String(meeting.bookmarks.length))]
      : []),
  ];

  const children: (Paragraph | Table)[] = [
    new Paragraph({
      children: [new TextRun({ text: 'MEETING NOTES', font: MONO, bold: true, size: 16, color: C.tealInk, characterSpacing: 30 })],
      spacing: { after: 100 },
    }),
    new Paragraph({
      children: [new TextRun({ text: title, size: 48, bold: true })],
      spacing: { before: 0, after: 60, line: 252, lineRule: LineRuleType.AUTO },
      keepNext: true,
    }),
    new Paragraph({
      children: meta,
      shading: { type: ShadingType.CLEAR, fill: C.plate, color: 'auto' },
      border: { left: { style: BorderStyle.SINGLE, size: 24, color: C.orange, space: 8 } },
      spacing: { before: 120, after: 280 },
    }),
    ...(blocks.length
      ? blockElements(blocks)
      : [new Paragraph({ children: [new TextRun({ text: 'No summary has been written for this meeting yet.', italics: true, color: C.muted })] })]),
  ];

  if (meeting.bookmarks.length) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun('Bookmarked moments')] }));
    for (const bookmark of meeting.bookmarks) {
      children.push(
        new Paragraph({
          children: [
            new TextRun({ text: `${bookmark.time}   `, font: MONO, bold: true, size: 17, color: C.orange }),
            ...(bookmark.note ? [new TextRun({ text: bookmark.note, bold: true })] : []),
            ...(bookmark.note && bookmark.line ? [new TextRun({ text: ' — ' })] : []),
            ...(bookmark.line ? [new TextRun({ text: bookmark.line, color: C.retro })] : []),
            ...(!bookmark.note && !bookmark.line ? [new TextRun({ text: 'Bookmarked', color: C.muted })] : []),
          ],
          shading: { type: ShadingType.CLEAR, fill: C.mustardWash, color: 'auto' },
          spacing: { after: 40 },
        })
      );
    }
  }

  if (meeting.transcript?.length) {
    children.push(
      new Paragraph({ heading: HeadingLevel.HEADING_2, pageBreakBefore: true, children: [new TextRun('Transcript')] })
    );
    for (const line of meeting.transcript) {
      children.push(
        new Paragraph({
          children: [
            new TextRun({ text: line.time, font: MONO, size: 15, color: line.bookmarked ? C.orange : C.muted, bold: line.bookmarked }),
            new TextRun({ text: '\t' }),
            new TextRun({ text: line.text, size: 19 }),
          ],
          tabStops: [{ type: TabStopType.LEFT, position: 900 }],
          indent: { left: 900, hanging: 900 },
          shading: line.bookmarked ? { type: ShadingType.CLEAR, fill: C.mustardWash, color: 'auto' } : undefined,
          spacing: { after: 40 },
        })
      );
    }
  }

  const header = new Header({
    children: [
      new Paragraph({
        children: [
          ...(mark ? [new ImageRun({ type: 'png', data: mark, transformation: { width: 14, height: 14 } }), new TextRun(' ')] : []),
          new TextRun({ text: BRAND.wordmarkPrefix, font: MONO, bold: true, size: 18 }),
          new TextRun({ text: '_', font: MONO, bold: true, size: 18, color: C.orange }),
          new TextRun({ text: BRAND.wordmarkSuffix, font: MONO, bold: true, size: 18 }),
          new TextRun({ text: `\t${title}`, size: 16, color: C.muted }),
        ],
        tabStops: [{ type: TabStopType.RIGHT, position: TabStopPosition.MAX }],
        border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: C.teal, space: 6 } },
      }),
    ],
  });

  const footer = new Footer({
    children: [
      new Paragraph({
        children: [
          new TextRun({ text: FOOTER_TEXT, size: 15, color: C.muted }),
          new TextRun({ children: ['\tPage ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], size: 15, color: C.muted }),
        ],
        tabStops: [{ type: TabStopType.RIGHT, position: TabStopPosition.MAX }],
      }),
    ],
  });

  const bulletLevels = ['•', '◦', '▪', '•'].map((text, level) => ({
    level,
    format: LevelFormat.BULLET,
    text,
    alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 360 + level * 360, hanging: 260 } }, run: { color: C.teal } },
  }));
  const numberLevels = [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN, LevelFormat.DECIMAL].map(
    (format, level) => ({
      level,
      format,
      text: `%${level + 1}.`,
      alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 360 + level * 360, hanging: 300 } }, run: { color: C.tealInk } },
    })
  );

  const doc = new Document({
    creator: BRAND.productName,
    title,
    description: `Meeting notes made with ${BRAND.productName}`,
    fonts: [
      { name: BODY, data: regular as unknown as Buffer, bold: bold as unknown as Buffer },
      { name: MONO, data: monoRegular as unknown as Buffer, bold: monoBold as unknown as Buffer },
    ],
    styles: {
      default: {
        document: { run: { font: BODY, size: 21, color: C.ink }, paragraph: { spacing: { after: 120, line: 288, lineRule: LineRuleType.AUTO } } },
        heading1: { run: { font: BODY, size: 32, bold: true, color: C.ink }, paragraph: { spacing: { before: 280, after: 100 } } },
        heading2: { run: { font: BODY, size: 26, bold: true, color: C.tealInk }, paragraph: { spacing: { before: 240, after: 80 } } },
        heading3: { run: { font: BODY, size: 23, bold: true, color: C.ink }, paragraph: { spacing: { before: 200, after: 60 } } },
        hyperlink: { run: { color: C.tealInk, underline: {} } },
      },
    },
    numbering: {
      config: [
        { reference: 'bullets', levels: bulletLevels },
        { reference: 'numbers', levels: numberLevels },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: letter ? { width: 12240, height: 15840 } : { width: 11906, height: 16838 },
            margin: { top: 1300, bottom: 1100, left: 1080, right: 1080, header: 560, footer: 560 },
          },
        },
        headers: { default: header },
        footers: { default: footer },
        children,
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  return new Uint8Array(await blob.arrayBuffer());
}
