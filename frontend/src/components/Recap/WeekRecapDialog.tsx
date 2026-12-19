'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { addDays, addWeeks, format, startOfDay, startOfWeek } from 'date-fns';
import { Copy, Mail, RotateCcw } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Mascot } from '@/components/Mascot';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';

interface RecapMeeting {
  id: string;
  title: string;
  createdAt: string;
}

interface RecapResponse {
  markdown: string;
  meetings: RecapMeeting[];
}

export type RecapRange = 'this-week' | 'last-week' | 'last-7-days';

const RANGES: { key: RecapRange; label: string }[] = [
  { key: 'this-week', label: 'This week' },
  { key: 'last-week', label: 'Last week' },
  { key: 'last-7-days', label: 'Last 7 days' },
];

/** The time span for a range, in local time, with a readable label. */
export function rangeBounds(range: RecapRange, now: Date = new Date()): { start: Date; end: Date; label: string } {
  const thisWeek = startOfWeek(now);
  let start: Date;
  let end: Date;
  let name: string;
  if (range === 'this-week') {
    start = thisWeek;
    end = addWeeks(thisWeek, 1);
    name = 'this week';
  } else if (range === 'last-week') {
    start = addWeeks(thisWeek, -1);
    end = thisWeek;
    name = 'last week';
  } else {
    start = addDays(startOfDay(now), -6);
    end = addDays(startOfDay(now), 1);
    name = 'the last 7 days';
  }
  const lastDay = addDays(end, -1);
  const span =
    format(start, 'MMM') === format(lastDay, 'MMM')
      ? `${format(start, 'MMM d')}–${format(lastDay, 'd')}`
      : `${format(start, 'MMM d')} – ${format(lastDay, 'MMM d')}`;
  return { start, end, label: `${name} (${span})` };
}

/** Markdown to plain text that reads well in an email. */
function toPlainText(markdown: string): string {
  return markdown
    .replace(/^#{1,6}\s*(.+)$/gm, (_, heading: string) => heading.toUpperCase())
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .trim();
}

interface WeekRecapDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialRange?: RecapRange;
}

/** "Summarize my week": one recap across every meeting in a date range. */
export function WeekRecapDialog({ open, onOpenChange, initialRange = 'this-week' }: WeekRecapDialogProps) {
  const router = useRouter();
  const { setCurrentMeeting } = useSidebar();
  const [range, setRange] = useState<RecapRange>(initialRange);
  const [recap, setRecap] = useState<RecapResponse | null>(null);
  const [isWriting, setIsWriting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const bounds = rangeBounds(range);

  const write = useCallback(async (which: RecapRange) => {
    const id = ++requestId.current;
    const { start, end, label } = rangeBounds(which);
    setIsWriting(true);
    setError(null);
    setRecap(null);
    try {
      const result = await invoke<RecapResponse>('summarize_period', {
        start: start.toISOString(),
        end: end.toISOString(),
        label,
      });
      if (id === requestId.current) setRecap(result);
    } catch (e) {
      if (id === requestId.current) setError(String(e));
    } finally {
      if (id === requestId.current) setIsWriting(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setRange(initialRange);
      write(initialRange);
    } else {
      requestId.current++;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pickRange = (next: RecapRange) => {
    setRange(next);
    write(next);
  };

  const copy = async () => {
    if (!recap) return;
    try {
      await navigator.clipboard.writeText(recap.markdown);
      toast.success('Recap copied');
    } catch {
      toast.error("Couldn't copy the recap");
    }
  };

  const email = async () => {
    if (!recap) return;
    const body = toPlainText(recap.markdown);
    try {
      await navigator.clipboard.writeText(body).catch(() => {});
      const complete = await invoke<boolean>('open_email_draft', { subject: `Recap of ${bounds.label}`, body });
      if (!complete) {
        toast.info('The recap is long, so only the subject was filled in', {
          description: 'The recap is on your clipboard: paste it into the email.',
        });
      }
    } catch (e) {
      toast.error("Couldn't open your email app", { description: String(e) });
    }
  };

  const openMeeting = (meeting: RecapMeeting) => {
    setCurrentMeeting({ id: meeting.id, title: meeting.title });
    onOpenChange(false);
    router.push(`/meeting-details?id=${meeting.id}`);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle>Recap of {bounds.label}</DialogTitle>
          <DialogDescription>Highlights, decisions and to-dos from all your meetings, in one place.</DialogDescription>
        </DialogHeader>

        <div className="flex gap-1" role="tablist" aria-label="Period">
          {RANGES.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={range === key}
              onClick={() => pickRange(key)}
              disabled={isWriting && range === key}
              className={`rounded-full px-3 py-1 text-sm font-medium transition-colors ${
                range === key ? 'bg-brand-teal-ink text-white' : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {isWriting ? (
            <div className="flex flex-col items-center py-10 text-center">
              <Mascot size={88} animate className="mb-3" />
              <p className="text-sm text-gray-600">Reading your meetings and writing the recap…</p>
              <p className="mt-1 text-xs text-gray-500">On-device models can take a minute or two.</p>
            </div>
          ) : error ? (
            <div className="space-y-3 py-4">
              <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
              <Button variant="outline" size="sm" onClick={() => write(range)}>
                <RotateCcw />
                Try again
              </Button>
            </div>
          ) : recap && recap.meetings.length === 0 ? (
            <div className="flex flex-col items-center py-10 text-center">
              <Mascot size={88} animate className="mb-3" />
              <p className="text-sm font-medium text-gray-800">No meetings {bounds.label.split(' (')[0]}</p>
              <p className="mt-1 text-xs text-gray-500">Try another period, or record a meeting first.</p>
            </div>
          ) : recap ? (
            <div className="space-y-4">
              <div className="prose prose-sm max-w-none prose-headings:mb-1.5 prose-headings:mt-4 prose-p:my-1.5 prose-ul:my-1.5 prose-li:my-0.5">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{recap.markdown}</ReactMarkdown>
              </div>
              <div>
                <p className="mb-1.5 text-xs font-medium text-gray-500">
                  From {recap.meetings.length} meeting{recap.meetings.length === 1 ? '' : 's'}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {recap.meetings.map((meeting) => (
                    <button
                      key={meeting.id}
                      type="button"
                      onClick={() => openMeeting(meeting)}
                      className="rounded-full border border-brand-border bg-white px-2.5 py-1 text-xs text-gray-700 hover:border-brand-teal hover:text-brand-teal-ink"
                    >
                      {meeting.title}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {recap && recap.meetings.length > 0 && !isWriting && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
            <Button variant="ghost" size="sm" onClick={() => write(range)}>
              <RotateCcw />
              Write again
            </Button>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={copy}>
                <Copy />
                Copy
              </Button>
              <Button size="sm" onClick={email}>
                <Mail />
                Email it
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
