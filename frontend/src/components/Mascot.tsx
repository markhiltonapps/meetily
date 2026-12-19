'use client';

import { useEffect, useState } from 'react';
import { BRAND } from '@/lib/brand';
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
  /** Set when the mascot is purely decorative next to text that says the same thing. */
  decorative?: boolean;
}

export function Mascot({ size = 96, className, animate = false, blink = true, decorative = true }: MascotProps) {
  const closed = useBlink(blink);

  return (
    <span
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : BRAND.mascotAlt}
      aria-hidden={decorative ? true : undefined}
      className={cn('relative block select-none', animate && 'motion-safe:animate-mascot-float', className)}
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
        className={cn('absolute inset-0 block h-full w-full object-contain', closed ? 'opacity-100' : 'opacity-0')}
      />
    </span>
  );
}
