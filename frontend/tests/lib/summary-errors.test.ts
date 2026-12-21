import { describe, expect, test } from 'bun:test';
import { friendlySummaryError } from '@/lib/summary-errors';

describe('friendlySummaryError', () => {
  test('explains a timeout and suggests a faster model', () => {
    const text = friendlySummaryError('Request timed out after 900s');
    expect(text).toContain('took too long');
    expect(text).toContain('Qwen 3.5 2B');
    expect(text).toContain('Details: Request timed out after 900s');
  });

  test('explains a memory failure from the built-in model', () => {
    expect(friendlySummaryError('Generation failed: unable to create the llama_context')).toContain('enough free memory');
  });

  test('explains a rejected API key', () => {
    expect(friendlySummaryError('OpenAI API error 401: Incorrect API key provided')).toContain('rejected the API key');
  });

  test('keeps unknown errors as they are, and fills in an empty one', () => {
    expect(friendlySummaryError('Something odd')).toBe('Something odd');
    expect(friendlySummaryError('')).toContain('try again');
  });

  test('shortens very long details', () => {
    const text = friendlySummaryError(`timed out ${'x'.repeat(500)}`);
    expect(text.length).toBeLessThan(400);
    expect(text.endsWith('…)')).toBe(true);
  });
});
