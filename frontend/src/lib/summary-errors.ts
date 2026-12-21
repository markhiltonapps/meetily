/**
 * Turns the technical errors summary generation can end with into a sentence
 * that says what to do next. The original text is kept at the end, shortened,
 * so a support request still carries the detail.
 */

interface ErrorRule {
  test: RegExp;
  message: string;
}

const RULES: ErrorRule[] = [
  {
    test: /too long for this model/i,
    message: 'This meeting is too long for the built-in AI in one go. Pick a cloud provider in Settings → Summary for very long meetings.',
  },
  {
    test: /timed out|timeout|took more than/i,
    message: 'The AI took too long on this computer. Try the faster "Qwen 3.5 2B" model in Settings → Summary, or a cloud provider.',
  },
  {
    test: /llama_context|failed to allocate|out of memory|insufficient memory|cannot allocate|bad_alloc/i,
    message: 'There wasn\'t enough free memory to run the AI model. Close some apps and try again, or pick a smaller model in Settings → Summary.',
  },
  {
    test: /failed to load model|unable to load model|model file|not downloaded|model not found|unknown model/i,
    message: 'The AI model file is missing or damaged. Download it again in Settings → Summary.',
  },
  {
    test: /sidecar|llama-helper|failed to spawn|broken pipe|helper process/i,
    message: 'The built-in AI stopped unexpectedly. Try again; if it keeps happening, restart the app.',
  },
  {
    test: /\b401\b|\b403\b|invalid api key|incorrect api key|unauthorized|authentication/i,
    message: 'Your AI provider rejected the API key. Check the key in Settings → Summary.',
  },
  {
    test: /\b429\b|rate limit|quota|insufficient_quota/i,
    message: 'Your AI provider is limiting requests or the account is out of credit. Wait a minute, or check your plan with the provider.',
  },
  {
    test: /connection refused|econnrefused|error sending request|dns|network|failed to connect/i,
    message: 'Couldn\'t reach the AI provider. Check your internet connection, or that Ollama is running if you use it.',
  },
  {
    test: /no transcript|empty transcript|transcript is empty/i,
    message: 'There\'s no transcript to summarize yet. Record or import some audio first.',
  },
];

const DETAIL_LIMIT = 160;

export function friendlySummaryError(raw: string | null | undefined): string {
  const text = (raw ?? '').trim();
  if (!text) return 'The summary couldn\'t be created. Please try again.';
  const rule = RULES.find(({ test }) => test.test(text));
  if (!rule) return text;
  const detail = text.length > DETAIL_LIMIT ? `${text.slice(0, DETAIL_LIMIT - 1)}…` : text;
  return `${rule.message} (Details: ${detail})`;
}
