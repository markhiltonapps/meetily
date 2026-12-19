'use client';

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Mascot } from '@/components/Mascot';
import { CELEBRATE_EVENT, type Celebration } from '@/lib/mascot-mood';

const SHOW_FOR_MS = 5000;

/**
 * The mascot hops up in the corner with a thumbs-up when something good
 * happens, such as a summary being ready. Mounted once in the layout.
 */
export function MascotCelebration() {
  const [current, setCurrent] = useState<(Celebration & { key: number }) | null>(null);

  useEffect(() => {
    const onCelebrate = (event: Event) => {
      const detail = (event as CustomEvent<Celebration>).detail;
      if (detail?.title) setCurrent({ ...detail, key: Date.now() });
    };
    window.addEventListener(CELEBRATE_EVENT, onCelebrate);
    return () => window.removeEventListener(CELEBRATE_EVENT, onCelebrate);
  }, []);

  useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(() => setCurrent(null), SHOW_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [current]);

  if (!current) return null;

  return (
    <div
      key={current.key}
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 right-4 z-[60] flex items-end gap-2 overflow-hidden pt-6"
    >
      <div className="pointer-events-auto mb-6 max-w-[240px] rounded-2xl rounded-br-sm border-2 border-brand-border bg-white px-3.5 py-2.5 shadow-lg motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-2 motion-safe:duration-300">
        <div className="flex items-start gap-2">
          <p className="text-sm font-semibold text-gray-900">{current.title}</p>
          <button
            type="button"
            onClick={() => setCurrent(null)}
            aria-label="Dismiss"
            className="-mr-1 -mt-0.5 rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        {current.description && <p className="mt-0.5 text-xs text-gray-600">{current.description}</p>}
      </div>
      <div className="relative motion-safe:animate-mascot-hop">
        <Mascot size={84} sleepWhenIdle={false} />
        {/* Thumbs-up badge at the mascot's hand. */}
        <span
          aria-hidden
          className="absolute -left-1 bottom-3 flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-brand-orange text-base shadow-md motion-safe:animate-mascot-thumb"
        >
          👍
        </span>
        <span aria-hidden className="absolute -top-1 right-1 text-sm text-brand-orange motion-safe:animate-ping">
          ✦
        </span>
        <span aria-hidden className="absolute left-2 top-3 text-xs text-brand-teal motion-safe:animate-pulse">
          ✦
        </span>
      </div>
    </div>
  );
}
