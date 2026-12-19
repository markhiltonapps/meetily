'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { parseISO, isValid, format } from 'date-fns';
import { Check, ChevronRight, ListChecks, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Mascot } from '@/components/Mascot';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';

interface ActionItem {
  id: string;
  text: string;
  meetingId: string;
  meetingTitle: string;
  meetingCreatedAt: string;
  doneAt: string | null;
}

type Filter = 'open' | 'done' | 'all';

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'open', label: 'Open' },
  { key: 'done', label: 'Done' },
  { key: 'all', label: 'All' },
];

function meetingDay(createdAt: string): string {
  const date = parseISO(createdAt);
  return isValid(date) ? format(date, 'EEE, MMM d') : '';
}

export default function ActionItemsPage() {
  const router = useRouter();
  const { setCurrentMeeting } = useSidebar();
  const [items, setItems] = useState<ActionItem[] | null>(null);
  const [filter, setFilter] = useState<Filter>('open');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    invoke<ActionItem[]>('list_action_items')
      .then(setItems)
      .catch((e) => {
        console.error('[ActionItems] Could not load action items:', e);
        setError(String(e));
        setItems([]);
      });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (item: ActionItem) => {
    const done = !item.doneAt;
    // Update right away; put it back if saving fails.
    setItems((prev) => prev?.map((i) => (i.id === item.id ? { ...i, doneAt: done ? new Date().toISOString() : null } : i)) ?? prev);
    try {
      await invoke('set_action_item_done', { id: item.id, done });
    } catch (e) {
      setItems((prev) => prev?.map((i) => (i.id === item.id ? item : i)) ?? prev);
      toast.error('Could not save that', { description: String(e) });
    }
  };

  const openCount = items?.filter((i) => !i.doneAt).length ?? 0;
  const doneCount = (items?.length ?? 0) - openCount;
  const counts: Record<Filter, number> = { open: openCount, done: doneCount, all: items?.length ?? 0 };

  // Items grouped by meeting, newest meeting first (the order they arrive in).
  const groups = useMemo(() => {
    const shown = (items ?? []).filter((i) => (filter === 'all' ? true : filter === 'done' ? !!i.doneAt : !i.doneAt));
    const byMeeting = new Map<string, { meetingId: string; title: string; createdAt: string; items: ActionItem[] }>();
    for (const item of shown) {
      let group = byMeeting.get(item.meetingId);
      if (!group) {
        group = { meetingId: item.meetingId, title: item.meetingTitle, createdAt: item.meetingCreatedAt, items: [] };
        byMeeting.set(item.meetingId, group);
      }
      group.items.push(item);
    }
    return Array.from(byMeeting.values());
  }, [items, filter]);

  const openMeeting = (meetingId: string, title: string) => {
    setCurrentMeeting({ id: meetingId, title });
    router.push(`/meeting-details?id=${meetingId}`);
  };

  return (
    <div className="flex h-screen flex-col bg-gray-50">
      {/* Header */}
      <div className="flex-shrink-0 border-b border-brand-border px-8 py-4">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="font-display text-xs uppercase tracking-[0.25em] text-brand-teal-ink">★ Action items ★</p>
            <h1 className="font-display text-lg font-bold uppercase tracking-[0.02em] text-gray-900">Your to-do list</h1>
            <p className="text-xs text-gray-500">
              {items === null
                ? 'Gathering action items from your meetings…'
                : `${openCount} open · ${doneCount} done — from the summaries of your meetings`}
            </p>
          </div>
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1.5 rounded-lg border border-brand-border px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>

        <div className="mt-3 flex gap-1" role="tablist" aria-label="Show">
          {FILTERS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              onClick={() => setFilter(key)}
              className={`rounded-full px-3 py-1 text-sm font-medium transition-colors ${
                filter === key ? 'bg-brand-teal-ink text-white' : 'text-gray-600 hover:bg-gray-200'
              }`}
            >
              {label}
              <span className={`ml-1.5 text-xs ${filter === key ? 'text-white/80' : 'text-gray-400'}`}>{counts[key]}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto max-w-3xl">
          {error && (
            <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
          )}

          {items !== null && items.length === 0 && !error && (
            <div className="flex flex-col items-center py-16 text-center">
              <Mascot size={110} animate />
              <h2 className="mt-4 text-base font-semibold text-gray-900">No action items yet</h2>
              <p className="mt-1 max-w-sm text-sm text-gray-500">
                When a meeting summary has an “Action items” or “Next steps” section, its to-dos show up here so you
                can tick them off.
              </p>
            </div>
          )}

          {items !== null && items.length > 0 && groups.length === 0 && (
            <div className="flex flex-col items-center py-16 text-center">
              <Mascot size={110} animate />
              <h2 className="mt-4 text-base font-semibold text-gray-900">
                {filter === 'open' ? 'All done!' : 'Nothing ticked off yet'}
              </h2>
              <p className="mt-1 text-sm text-gray-500">
                {filter === 'open' ? 'Every action item is checked off. Nice work.' : 'Items you tick off show up here.'}
              </p>
            </div>
          )}

          <div className="space-y-4">
            {groups.map((group) => (
              <section key={group.meetingId} className="overflow-hidden rounded-xl border border-brand-border bg-white">
                <button
                  type="button"
                  onClick={() => openMeeting(group.meetingId, group.title)}
                  className="group flex w-full items-center justify-between gap-3 border-b border-brand-border px-4 py-2.5 text-left hover:bg-gray-50"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-gray-900">{group.title}</p>
                    <p className="text-xs text-gray-500">{meetingDay(group.createdAt)}</p>
                  </div>
                  <span className="flex items-center gap-1 text-xs font-medium text-brand-teal-ink opacity-70 group-hover:opacity-100">
                    Open meeting
                    <ChevronRight className="h-3.5 w-3.5" />
                  </span>
                </button>
                <ul>
                  {group.items.map((item) => {
                    const done = !!item.doneAt;
                    return (
                      <li key={item.id} className="border-b border-gray-100 last:border-b-0">
                        <label className="flex cursor-pointer items-start gap-3 px-4 py-2.5 hover:bg-gray-50">
                          <input
                            type="checkbox"
                            checked={done}
                            onChange={() => toggle(item)}
                            className="peer sr-only"
                          />
                          <span
                            aria-hidden
                            className={`mt-0.5 flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center rounded border-2 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-brand-teal ${
                              done ? 'border-brand-teal-ink bg-brand-teal-ink' : 'border-gray-300 bg-white'
                            }`}
                          >
                            {done && <Check className="h-3 w-3 text-white" strokeWidth={3} />}
                          </span>
                          <span className={`text-sm leading-snug ${done ? 'text-gray-400 line-through' : 'text-gray-800'}`}>
                            {item.text}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>

          {items !== null && items.length > 0 && (
            <p className="mt-6 flex items-center justify-center gap-1.5 text-xs text-gray-400">
              <ListChecks className="h-3.5 w-3.5" />
              Edit a meeting’s summary to change its action items.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
