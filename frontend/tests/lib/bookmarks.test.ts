import { describe, expect, test } from 'bun:test';
import { bookmarkTargets, formatBookmarkTime, markBookmarkedLines } from '../../src/lib/bookmarks';

// Synthetic transcript lines (seconds from the start of the recording).
const lines = [
  { id: 'a', timestamp: 0, text: '[00:00] Welcome everyone.' },
  { id: 'b', timestamp: 12, text: '[00:12] Let us talk pricing.' },
  { id: 'c', timestamp: 40, text: '[00:40] The plan costs ten dollars.' },
  { id: 'd', timestamp: 75, text: '[01:15] Next steps then.' },
];
const at = (atSeconds: number, note?: string) => ({ atSeconds, createdAt: '2026-12-19T10:00:00Z', note });

describe('bookmarks', () => {
  test('point at the line being spoken when pressed', () => {
    const targets = bookmarkTargets(lines, [at(45), at(12), at(500)]);
    expect([...targets.keys()].sort()).toEqual(['b', 'c', 'd']);
  });

  test('a bookmark before anything was said points at the first line', () => {
    expect([...bookmarkTargets([lines[1], lines[0]], [at(-1)]).keys()]).toEqual(['a']);
  });

  test('two bookmarks on one line keep the one with a note', () => {
    const targets = bookmarkTargets(lines, [at(41), at(44, 'price')]);
    expect(targets.size).toBe(1);
    expect(targets.get('c')?.note).toBe('price');
  });

  test('summary text flags bookmarked lines and asks the summary to cover them', () => {
    const marked = markBookmarkedLines(lines, [at(50, 'price')]);
    expect(marked).toHaveLength(lines.length + 1);
    expect(marked[0]).toContain('Make sure the summary covers each of them');
    expect(marked[3]).toBe('⭐ BOOKMARKED (price): [00:40] The plan costs ten dollars.');
    expect(marked[2]).toBe(lines[1].text);
  });

  test('summary text is unchanged without bookmarks', () => {
    expect(markBookmarkedLines(lines, [])).toEqual(lines.map((line) => line.text));
  });

  test('times read as minutes and seconds', () => {
    expect(formatBookmarkTime(5)).toBe('0:05');
    expect(formatBookmarkTime(754.9)).toBe('12:34');
    expect(formatBookmarkTime(3725)).toBe('1:02:05');
  });
});
