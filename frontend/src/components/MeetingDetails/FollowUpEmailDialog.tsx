'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Copy, Mail, RotateCcw } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Mascot } from '@/components/Mascot';

interface FollowUpEmail {
  subject: string;
  body: string;
}

interface FollowUpEmailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingTitle: string;
  meetingDate?: string;
  /** The summary as currently shown, including unsaved edits. */
  getSummaryMarkdown: () => Promise<string>;
}

/** Drafts a recap email from the meeting summary, ready to copy or send. */
export function FollowUpEmailDialog({
  open,
  onOpenChange,
  meetingTitle,
  meetingDate,
  getSummaryMarkdown,
}: FollowUpEmailDialogProps) {
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [isDrafting, setIsDrafting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draftId = useRef(0);

  const draft = useCallback(async () => {
    const id = ++draftId.current;
    setIsDrafting(true);
    setError(null);
    try {
      const summaryMarkdown = await getSummaryMarkdown();
      const email = await invoke<FollowUpEmail>('draft_follow_up_email', {
        title: meetingTitle,
        summaryMarkdown,
        meetingDate: meetingDate ?? null,
      });
      if (id !== draftId.current) return;
      setSubject(email.subject);
      setBody(email.body);
    } catch (e) {
      if (id === draftId.current) setError(String(e));
    } finally {
      if (id === draftId.current) setIsDrafting(false);
    }
  }, [getSummaryMarkdown, meetingTitle, meetingDate]);

  // Write a fresh draft each time the dialog opens.
  useEffect(() => {
    if (open) {
      setSubject('');
      setBody('');
      draft();
    } else {
      draftId.current++;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${what} copied`);
    } catch {
      toast.error(`Couldn't copy the ${what.toLowerCase()}`);
    }
  };

  const openInEmailApp = async () => {
    try {
      // Also on the clipboard, in case the email app drops long text.
      await navigator.clipboard.writeText(body).catch(() => {});
      const complete = await invoke<boolean>('open_email_draft', { subject, body });
      if (!complete) {
        toast.info('The email is long, so only the subject was filled in', {
          description: 'The message is on your clipboard: paste it into the email.',
        });
      }
    } catch (e) {
      toast.error("Couldn't open your email app", { description: String(e) });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Follow-up email</DialogTitle>
          <DialogDescription>
            A recap for everyone who was there, written from the summary. Check it before you send it.
          </DialogDescription>
        </DialogHeader>

        {isDrafting ? (
          <div className="flex flex-col items-center py-10 text-center">
            <Mascot size={88} animate className="mb-3" />
            <p className="text-sm text-gray-600">Writing your email…</p>
            <p className="mt-1 text-xs text-gray-500">On-device models can take up to a minute.</p>
          </div>
        ) : error ? (
          <div className="space-y-3 py-4">
            <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
            <Button variant="outline" size="sm" onClick={draft}>
              <RotateCcw />
              Try again
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <label htmlFor="follow-up-subject" className="mb-1 block text-xs font-medium text-gray-600">
                Subject
              </label>
              <div className="flex gap-2">
                <input
                  id="follow-up-subject"
                  value={subject}
                  onChange={(event) => setSubject(event.target.value)}
                  className="h-9 flex-1 rounded-md border border-gray-300 bg-white px-3 text-sm focus:border-brand-teal focus:outline-none focus:ring-2 focus:ring-brand-teal/30"
                />
                <Button variant="outline" size="sm" title="Copy subject" onClick={() => copy(subject, 'Subject')}>
                  <Copy />
                </Button>
              </div>
            </div>
            <div>
              <label htmlFor="follow-up-body" className="mb-1 block text-xs font-medium text-gray-600">
                Message
              </label>
              <textarea
                id="follow-up-body"
                value={body}
                onChange={(event) => setBody(event.target.value)}
                rows={14}
                className="w-full resize-y rounded-md border border-gray-300 bg-white px-3 py-2 text-sm leading-relaxed focus:border-brand-teal focus:outline-none focus:ring-2 focus:ring-brand-teal/30"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button variant="ghost" size="sm" onClick={draft}>
                <RotateCcw />
                Write again
              </Button>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => copy(body, 'Message')}>
                  <Copy />
                  Copy message
                </Button>
                <Button size="sm" onClick={openInEmailApp} disabled={!body.trim()}>
                  <Mail />
                  Open in email app
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
