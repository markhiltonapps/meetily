/**
 * Turns summary markdown into a small, format-neutral block model that the
 * PDF and Word exporters (pdf.ts, docx.ts) both render. Keeping one parse
 * means both files show the same content.
 */
import { Lexer, type Token, type Tokens } from 'marked';

export interface Inline {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  link?: string;
}

export interface ListItem {
  inlines: Inline[];
  /** true / false for "- [x]" / "- [ ]" items, undefined for plain items. */
  checked?: boolean;
  children: Block[];
}

export type Block =
  | { kind: 'heading'; level: number; inlines: Inline[] }
  | { kind: 'paragraph'; inlines: Inline[] }
  | { kind: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { kind: 'table'; header: Inline[][]; rows: Inline[][][] }
  | { kind: 'quote'; blocks: Block[] }
  | { kind: 'code'; text: string }
  | { kind: 'rule' };

type Style = Omit<Inline, 'text'>;

const decode = (text: string) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

function inlinesOf(tokens: Token[] | undefined, style: Style = {}): Inline[] {
  const out: Inline[] = [];
  for (const token of tokens ?? []) {
    switch (token.type) {
      case 'strong':
        out.push(...inlinesOf((token as Tokens.Strong).tokens, { ...style, bold: true }));
        break;
      case 'em':
        out.push(...inlinesOf((token as Tokens.Em).tokens, { ...style, italic: true }));
        break;
      case 'del':
        out.push(...inlinesOf((token as Tokens.Del).tokens, { ...style, strike: true }));
        break;
      case 'codespan':
        out.push({ ...style, code: true, text: decode((token as Tokens.Codespan).text) });
        break;
      case 'link':
        out.push(...inlinesOf((token as Tokens.Link).tokens, { ...style, link: (token as Tokens.Link).href }));
        break;
      case 'br':
        out.push({ ...style, text: '\n' });
        break;
      case 'text': {
        const text = token as Tokens.Text;
        if (text.tokens?.length) out.push(...inlinesOf(text.tokens, style));
        else out.push({ ...style, text: decode(text.text) });
        break;
      }
      case 'html': {
        // Drop markup such as <u>; a <br> becomes a line break.
        const html = (token as Tokens.HTML).text;
        if (/^<br\s*\/?>$/i.test(html.trim())) out.push({ ...style, text: '\n' });
        else {
          const words = html.replace(/<[^>]*>/g, '');
          if (words) out.push({ ...style, text: decode(words) });
        }
        break;
      }
      default:
        if ('text' in token && typeof token.text === 'string') out.push({ ...style, text: decode(token.text) });
    }
  }
  // Merge neighbours with the same style so renderers get fewer runs.
  const merged: Inline[] = [];
  for (const inline of out) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.bold === inline.bold &&
      last.italic === inline.italic &&
      last.strike === inline.strike &&
      last.code === inline.code &&
      last.link === inline.link
    ) {
      last.text += inline.text;
    } else {
      merged.push({ ...inline });
    }
  }
  return merged;
}

function listItem(item: Tokens.ListItem): ListItem {
  const inlines: Inline[] = [];
  const children: Block[] = [];
  for (const token of item.tokens) {
    if (token.type === 'text' || token.type === 'paragraph') {
      if (inlines.length) inlines.push({ text: ' ' });
      const inner = (token as Tokens.Text).tokens;
      inlines.push(...(inner?.length ? inlinesOf(inner) : [{ text: decode((token as Tokens.Text).text) }]));
    } else if (token.type === 'checkbox') {
      // The checked state is on the item itself.
    } else {
      children.push(...blocksOf([token]));
    }
  }
  return { inlines, checked: item.task ? !!item.checked : undefined, children };
}

function blocksOf(tokens: Token[]): Block[] {
  const blocks: Block[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'heading':
        blocks.push({ kind: 'heading', level: (token as Tokens.Heading).depth, inlines: inlinesOf((token as Tokens.Heading).tokens) });
        break;
      case 'paragraph':
        blocks.push({ kind: 'paragraph', inlines: inlinesOf((token as Tokens.Paragraph).tokens) });
        break;
      case 'text': {
        const inner = (token as Tokens.Text).tokens;
        blocks.push({ kind: 'paragraph', inlines: inner?.length ? inlinesOf(inner) : [{ text: decode((token as Tokens.Text).text) }] });
        break;
      }
      case 'list': {
        const list = token as Tokens.List;
        blocks.push({
          kind: 'list',
          ordered: list.ordered,
          start: typeof list.start === 'number' ? list.start : 1,
          items: list.items.map(listItem),
        });
        break;
      }
      case 'table': {
        const table = token as Tokens.Table;
        blocks.push({
          kind: 'table',
          header: table.header.map((cell) => inlinesOf(cell.tokens)),
          rows: table.rows.map((row) => row.map((cell) => inlinesOf(cell.tokens))),
        });
        break;
      }
      case 'blockquote':
        blocks.push({ kind: 'quote', blocks: blocksOf((token as Tokens.Blockquote).tokens) });
        break;
      case 'code':
        blocks.push({ kind: 'code', text: (token as Tokens.Code).text });
        break;
      case 'hr':
        blocks.push({ kind: 'rule' });
        break;
      case 'html': {
        const words = (token as Tokens.HTML).text.replace(/<[^>]*>/g, '').trim();
        if (words) blocks.push({ kind: 'paragraph', inlines: [{ text: decode(words) }] });
        break;
      }
      default:
        break; // 'space' and anything unknown
    }
  }
  return blocks;
}

export function markdownToBlocks(markdown: string): Block[] {
  return blocksOf(new Lexer({ gfm: true }).lex(markdown.replace(/\r\n?/g, '\n')));
}

/** Plain text of some inlines (for tests and fallbacks). */
export const plainText = (inlines: Inline[]) => inlines.map((inline) => inline.text).join('');
