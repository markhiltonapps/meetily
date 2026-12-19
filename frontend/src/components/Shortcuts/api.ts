import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

export interface ShortcutSettings {
  enabled: boolean;
  /** Global-hotkey format, e.g. "CommandOrControl+Alt+R". */
  recordToggle: string;
  /** Bookmarks the current moment while recording. */
  bookmark: string;
  /** False when another app owns the keys or the system blocks shortcuts. */
  registered: boolean;
  bookmarkRegistered: boolean;
}

export const DEFAULT_RECORD_SHORTCUT = 'CommandOrControl+Alt+R';
export const DEFAULT_BOOKMARK_SHORTCUT = 'CommandOrControl+Alt+B';

export const getShortcutSettings = () => invoke<ShortcutSettings>('get_shortcut_settings');

export const setShortcutSettings = (enabled: boolean, recordToggle: string, bookmark?: string) =>
  invoke<ShortcutSettings>('set_shortcut_settings', { enabled, recordToggle, bookmark: bookmark ?? null });

export const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const MAC_SYMBOLS: Record<string, string> = {
  CommandOrControl: '⌘',
  Command: '⌘',
  Super: '⌘',
  Control: '⌃',
  Alt: '⌥',
  Shift: '⇧',
};

const OTHER_NAMES: Record<string, string> = {
  CommandOrControl: 'Ctrl',
  Control: 'Ctrl',
  Command: 'Win',
  Super: 'Win',
  Alt: 'Alt',
  Shift: 'Shift',
};

/** The keys of a shortcut as people see them: ["Ctrl", "Alt", "R"] or ["⌘", "⌥", "R"]. */
export function shortcutKeys(shortcut: string): string[] {
  const names = isMac() ? MAC_SYMBOLS : OTHER_NAMES;
  return shortcut.split('+').map((part) => names[part] ?? part.replace(/^Key/, '').replace(/^Digit/, ''));
}

export const formatShortcut = (shortcut: string) => shortcutKeys(shortcut).join(isMac() ? '' : '+');

/**
 * Turn a key press into a shortcut string, or null while only modifiers are
 * held or the combination would get in the way of normal typing.
 */
export function shortcutFromEvent(event: KeyboardEvent): string | null {
  const code = event.code;
  if (/^(Control|Shift|Alt|Meta|OS)(Left|Right)?$/.test(code) || code === '') return null;

  const mac = isMac();
  const parts: string[] = [];
  if (mac ? event.metaKey : event.ctrlKey) parts.push('CommandOrControl');
  if (mac && event.ctrlKey) parts.push('Control');
  if (!mac && event.metaKey) parts.push('Super');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');

  const isFunctionKey = /^F\d{1,2}$/.test(code);
  const hasRealModifier = parts.some((p) => p !== 'Shift');
  if (!isFunctionKey && !hasRealModifier) return null;

  const key = code.startsWith('Key') ? code.slice(3) : code.startsWith('Digit') ? code.slice(5) : code;
  return [...parts, key].join('+');
}

/** The record shortcut as shown to people ("Ctrl+Alt+R"), or null when it isn't active. */
export const useRecordShortcutLabel = () => useShortcutLabel('record');

/** The bookmark shortcut as shown to people ("Ctrl+Alt+B"), or null when it isn't active. */
export const useBookmarkShortcutLabel = () => useShortcutLabel('bookmark');

function useShortcutLabel(which: 'record' | 'bookmark'): string | null {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    getShortcutSettings()
      .then((settings) => {
        if (cancelled || !settings.enabled) return;
        if (which === 'record' && settings.registered) setLabel(formatShortcut(settings.recordToggle));
        if (which === 'bookmark' && settings.bookmarkRegistered) setLabel(formatShortcut(settings.bookmark));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [which]);
  return label;
}
