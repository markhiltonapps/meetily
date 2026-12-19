'use client';

import { useSyncExternalStore } from 'react';

/**
 * Moods for the mascot: it dozes off when nobody has touched the app for a
 * while, and cheers when something good happens (a summary is ready).
 */

export const CELEBRATE_EVENT = 'neato:mascot-celebrate';

export interface Celebration {
  title: string;
  description?: string;
}

/** Show the mascot cheering in the corner of the window. */
export function celebrate(celebration: Celebration): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<Celebration>(CELEBRATE_EVENT, { detail: celebration }));
}

/** How long without mouse or keyboard activity before the mascot dozes off. */
export const IDLE_AFTER_MS = 2 * 60 * 1000;
const CHECK_EVERY_MS = 10_000;
const ACTIVITY_EVENTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

// One set of listeners and one timer, shared by every mascot on screen.
let idle = false;
let lastActive = 0;
let detach: (() => void) | undefined;
const subscribers = new Set<() => void>();

function setIdle(value: boolean) {
  if (idle === value) return;
  idle = value;
  subscribers.forEach((notify) => notify());
}

function onActivity() {
  lastActive = Date.now();
  if (idle) setIdle(false);
}

function subscribe(notify: () => void): () => void {
  subscribers.add(notify);
  if (subscribers.size === 1) {
    lastActive = Date.now();
    ACTIVITY_EVENTS.forEach((name) => window.addEventListener(name, onActivity, { passive: true }));
    const timer = window.setInterval(() => setIdle(Date.now() - lastActive >= IDLE_AFTER_MS), CHECK_EVERY_MS);
    detach = () => {
      ACTIVITY_EVENTS.forEach((name) => window.removeEventListener(name, onActivity));
      window.clearInterval(timer);
    };
  }
  return () => {
    subscribers.delete(notify);
    if (subscribers.size === 0) {
      detach?.();
      detach = undefined;
      idle = false;
    }
  };
}

/** True once the person has left the app alone for a couple of minutes. */
export function useIdle(enabled = true): boolean {
  const value = useSyncExternalStore(
    subscribe,
    () => idle,
    () => false,
  );
  return enabled && value;
}
