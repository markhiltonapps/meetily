'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowLeft, ArrowUp, CalendarRange, LoaderIcon, MessageSquareText, RefreshCw, RotateCcw } from 'lucide-react';
import { WeekRecapDialog } from '@/components/Recap/WeekRecapDialog';
import { Mascot } from '@/components/Mascot';
import { BRAND } from '@/lib/brand';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';

interface AskSource {
  meetingId: string;
  title: string;
  createdAt: string;
  snippet: string;
}

interface AskResponse {
  answer: string;
  sources: AskSource[];
  /** Related words the search also looked for (from the AI model). */
  relatedTerms?: string[];
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  sources?: AskSource[];
  relatedTerms?: string[];
  error?: boolean;
}

// Starter questions. The first one always shows; the rest rotate.
const SUGGESTIONS_ALL = [
  'What did we decide in my last meeting?',
  'What are my open action items?',
  'Summarize this week’s meetings',
  'What did I promise to do this week?',
  'Who am I waiting on for something?',
  'When did we last talk about pricing?',
  'What risks or concerns came up recently?',
  'What questions are still open?',
  'What deadlines are coming up?',
  'What did customers ask for?',
  'Which meetings had decisions about budget?',
  'What changed since last week?',
];

const SUGGESTIONS_ONE = [
  'What were the key decisions?',
  'What are the action items and who owns them?',
  'What questions were left open?',
  'Write a short follow-up email',
  'What did I agree to do?',
  'Were any numbers, prices or dates mentioned?',
  'What concerns did people raise?',
  'Summarize this in three bullet points',
];

// Offered under the latest answer.
const FOLLOW_UPS_ALL = [
  'Which meeting was that in?',
  'What are the next steps?',
  'Who owns each next step?',
  'Turn this into a short email',
  'Anything else related to this?',
];

const FOLLOW_UPS_ONE = [
  'What are the next steps?',
  'Who said that?',
  'Turn this into a short email',
  'Explain that in more detail',
];

/** The first suggestion, then `count - 1` others picked at random. */
function pickSuggestions(list: string[], count: number): string[] {
  const rest = list.slice(1);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [list[0], ...rest.slice(0, count - 1)];
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function AskContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const meetingId = searchParams.get('meeting');
  const { meetings } = useSidebar();
  const meetingTitle = meetingId ? meetings.find((m) => m.id === meetingId)?.title : undefined;

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isAsking, setIsAsking] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // New scope, new conversation.
  useEffect(() => {
    setMessages([]);
    inputRef.current?.focus();
  }, [meetingId]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, isAsking]);

  const ask = async (text: string) => {
    const question = text.trim();
    if (!question || isAsking) return;
    const history = messages
      .filter((m) => !m.error)
      .map(({ role, content }) => ({ role, content }));
    setMessages((prev) => [...prev, { role: 'user', content: question }]);
    setInput('');
    setIsAsking(true);
    try {
      const response = await invoke<AskResponse>('ask_meetings', {
        question,
        meetingId: meetingId ?? null,
        history,
      });
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: response.answer,
          sources: response.sources,
          relatedTerms: response.relatedTerms,
        },
      ]);
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: String(error), error: true },
      ]);
    } finally {
      setIsAsking(false);
      inputRef.current?.focus();
    }
  };

  const [shuffle, setShuffle] = useState(0);
  const [recapOpen, setRecapOpen] = useState(false);
  const suggestions = useMemo(
    () => pickSuggestions(meetingId ? SUGGESTIONS_ONE : SUGGESTIONS_ALL, 4),
    // A new set for each scope, and when asked for more ideas.
    [meetingId, shuffle],
  );
  const lastMessage = messages[messages.length - 1];
  const lastQuestion = [...messages].reverse().find((m) => m.role === 'user')?.content;
  const followUps =
    !isAsking && lastMessage?.role === 'assistant' && !lastMessage.error
      ? (meetingId ? FOLLOW_UPS_ONE : FOLLOW_UPS_ALL).filter((q) => q !== lastQuestion).slice(0, 3)
      : [];

  return (
    <div className="flex h-screen flex-col bg-gray-50">
      {/* Header */}
      <div className="flex-shrink-0 border-b border-brand-border px-8 py-4">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            {meetingId && (
              <button
                type="button"
                onClick={() => router.push(`/meeting-details?id=${meetingId}`)}
                className="rounded p-1 text-gray-600 hover:text-gray-900"
                aria-label="Back to meeting"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div className="min-w-0">
              <p className="font-display text-xs uppercase tracking-[0.25em] text-brand-teal-ink">★ Ask ★</p>
              <h1 className="truncate font-display text-lg font-bold uppercase tracking-[0.02em] text-gray-900">
                {meetingId ? meetingTitle ?? 'This meeting' : 'Your meetings'}
              </h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {!meetingId && (
              <button
                type="button"
                onClick={() => setRecapOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-brand-border px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100"
              >
                <CalendarRange className="h-3.5 w-3.5" />
                Summarize my week
              </button>
            )}
            {meetingId && (
              <button
                type="button"
                onClick={() => router.push('/ask')}
                className="rounded-lg border border-brand-border px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100"
              >
                Ask all meetings
              </button>
            )}
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => setMessages([])}
                className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                New chat
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Conversation */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto w-full max-w-3xl space-y-6">
          {messages.length === 0 && (
            <div className="flex flex-col items-center pt-8 text-center">
              <Mascot size={112} animate className="mb-4" />
              <h2 className="font-display text-xl font-bold text-gray-900">
                {meetingId ? 'Ask about this meeting' : 'Ask your meetings anything'}
              </h2>
              <p className="mt-2 max-w-md text-sm text-gray-600">
                {BRAND.productName} searches your transcripts and notes and answers with the AI model
                you chose in Settings. With the built-in model, everything stays on this computer.
              </p>
              <div className="mt-6 grid w-full max-w-xl grid-cols-1 gap-2 sm:grid-cols-2">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => ask(suggestion)}
                    className="rounded-xl border-2 border-brand-border bg-brand-plate px-4 py-3 text-left text-sm text-gray-800 shadow-sm transition-colors hover:border-brand-teal"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setShuffle((n) => n + 1)}
                className="mt-3 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-800"
              >
                <RefreshCw className="h-3 w-3" />
                More ideas
              </button>
            </div>
          )}

          {messages.map((message, index) =>
            message.role === 'user' ? (
              <div key={index} className="flex justify-end">
                <div className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-brand-ink px-4 py-2.5 text-sm text-brand-cream">
                  {message.content}
                </div>
              </div>
            ) : (
              <div key={index} className="flex gap-3">
                <Mascot size={32} blink={false} className="mt-1 h-8 w-8 flex-shrink-0 self-start object-contain" />
                <div className="min-w-0 flex-1">
                  <div
                    className={`rounded-2xl rounded-tl-sm border-2 px-4 py-3 text-sm ${
                      message.error
                        ? 'border-red-200 bg-red-50 text-red-800'
                        : 'border-brand-border bg-brand-plate text-gray-900'
                    }`}
                  >
                    {message.error ? (
                      message.content
                    ) : (
                      <div className="prose prose-sm max-w-none prose-p:my-1.5 prose-ul:my-1.5 prose-li:my-0.5">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
                      </div>
                    )}
                  </div>
                  {message.sources && message.sources.length > 0 && (
                    <div className="mt-2">
                      <p className="mb-1.5 font-display text-[11px] uppercase tracking-[0.15em] text-gray-500">
                        From your meetings
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {message.sources.map((source) => (
                          <button
                            key={source.meetingId}
                            type="button"
                            title={source.snippet}
                            onClick={() => router.push(`/meeting-details?id=${source.meetingId}`)}
                            className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-brand-border bg-gray-50 px-3 py-1 text-xs text-gray-700 hover:border-brand-teal hover:text-gray-900"
                          >
                            <MessageSquareText className="h-3.5 w-3.5 flex-shrink-0 text-brand-teal-ink" />
                            <span className="truncate">{source.title}</span>
                            <span className="flex-shrink-0 text-gray-500">· {formatDate(source.createdAt)}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {message.relatedTerms && message.relatedTerms.length > 0 && (
                    <p
                      className="mt-1.5 truncate text-[11px] text-gray-500"
                      title={message.relatedTerms.join(', ')}
                    >
                      Also searched for: {message.relatedTerms.slice(0, 8).join(', ')}
                      {message.relatedTerms.length > 8 ? '…' : ''}
                    </p>
                  )}
                </div>
              </div>
            ),
          )}

          {followUps.length > 0 && (
            <div className="flex flex-wrap gap-2 pl-11">
              {followUps.map((question) => (
                <button
                  key={question}
                  type="button"
                  onClick={() => ask(question)}
                  className="rounded-full border border-brand-border bg-white/60 px-3 py-1 text-xs text-gray-700 transition-colors hover:border-brand-teal hover:text-gray-900"
                >
                  {question}
                </button>
              ))}
            </div>
          )}

          {isAsking && (
            <div className="flex items-center gap-3 text-sm text-gray-600">
              <Mascot size={32} animate className="h-8 w-8 object-contain" />
              <LoaderIcon className="h-4 w-4 animate-spin" />
              Reading your meetings… on-device models can take up to a minute.
            </div>
          )}
        </div>
      </div>

      {/* Input */}
      <div className="flex-shrink-0 border-t border-brand-border px-8 py-4">
        <form
          className="mx-auto flex w-full max-w-3xl items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            ask(input);
          }}
        >
          <textarea
            ref={inputRef}
            value={input}
            rows={1}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                ask(input);
              }
            }}
            placeholder={meetingId ? 'Ask about this meeting…' : 'Ask about your meetings…'}
            className="max-h-40 min-h-[44px] flex-1 resize-none rounded-xl border-2 border-brand-border bg-brand-plate px-4 py-2.5 text-sm text-gray-900 placeholder:text-gray-500 focus:border-brand-teal focus:outline-none"
          />
          <button
            type="submit"
            disabled={!input.trim() || isAsking}
            aria-label="Ask"
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl bg-brand-orange text-brand-cream shadow-sm transition-opacity disabled:opacity-40"
          >
            <ArrowUp className="h-5 w-5" />
          </button>
        </form>
      </div>
      <WeekRecapDialog open={recapOpen} onOpenChange={setRecapOpen} />
    </div>
  );
}

export default function AskPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-screen items-center justify-center">
          <LoaderIcon className="size-6 animate-spin" />
        </div>
      }
    >
      <AskContent />
    </Suspense>
  );
}
