'use client';

import { useEffect, useState } from 'react';
import { BRAND } from '@/lib/brand';
import { useIdle } from '@/lib/mascot-mood';
import { cn } from '@/lib/utils';

/**
 * True for a split second every few seconds, so the mascot blinks.
 *
 * Costs one timer per mascot. Skipped for people who ask their system for
 * reduced motion, and paused while the window is hidden.
 */
export function useBlink(enabled = true): boolean {
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    let timer: number | undefined;
    const schedule = (delay: number) => {
      timer = window.setTimeout(blink, delay);
    };
    const blink = () => {
      if (document.visibilityState !== 'visible') {
        schedule(3000);
        return;
      }
      setClosed(true);
      timer = window.setTimeout(() => {
        setClosed(false);
        // Now and then a quick double blink, otherwise a pause of a few seconds.
        schedule(Math.random() < 0.2 ? 170 : 2600 + Math.random() * 3800);
      }, 130);
    };

    schedule(1200 + Math.random() * 2500);
    return () => window.clearTimeout(timer);
  }, [enabled]);

  return closed;
}

interface MascotProps {
  /** Rendered width and height in pixels. */
  size?: number;
  className?: string;
  /** Gentle floating motion (skipped when the user prefers reduced motion). */
  animate?: boolean;
  /** Blinks every few seconds (skipped when the user prefers reduced motion). */
  blink?: boolean;
  /** Dozes off when the app is left alone for a while. Defaults to `animate`. */
  sleepWhenIdle?: boolean;
  /** Set when the mascot is purely decorative next to text that says the same thing. */
  decorative?: boolean;
}

/** Little "z"s drifting up from a sleeping mascot. */
export function SleepZs({ size, className }: { size: number; className?: string }) {
  const fontSize = Math.max(10, Math.round(size * 0.16));
  return (
    <span aria-hidden className={cn('pointer-events-none absolute', className)} style={{ fontSize }}>
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          className="absolute left-0 top-0 font-display font-bold text-brand-teal-ink opacity-0 motion-safe:animate-mascot-zzz motion-reduce:opacity-70"
          style={{ animationDelay: `${index * 1.1}s`, fontSize: `${1 - index * 0.18}em`, left: `${index * 0.35}em` }}
        >
          z
        </span>
      ))}
    </span>
  );
}

export function Mascot({
  size = 96,
  className,
  animate = false,
  blink = true,
  sleepWhenIdle,
  decorative = true,
}: MascotProps) {
  const asleep = useIdle(sleepWhenIdle ?? animate);
  const closed = useBlink(blink && !asleep);

  return (
    <span
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : BRAND.mascotAlt}
      aria-hidden={decorative ? true : undefined}
      className={cn(
        'relative block select-none',
        animate && (asleep ? 'motion-safe:animate-mascot-breathe' : 'motion-safe:animate-mascot-float'),
        className,
      )}
      style={{ width: size, height: size }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={BRAND.mascotSrc}
        alt=""
        width={size}
        height={size}
        draggable={false}
        className="block h-full w-full object-contain"
      />
      {/* Closed eyes laid over the open ones, so a blink swaps no image. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={BRAND.mascotBlinkSrc}
        alt=""
        width={size}
        height={size}
        draggable={false}
        className={cn('absolute inset-0 block h-full w-full object-contain', closed || asleep ? 'opacity-100' : 'opacity-0')}
      />
      {asleep && <SleepZs size={size} className="right-[8%] top-[2%]" />}
    </span>
  );
}
