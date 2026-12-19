'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import {
  DEFAULT_BOOKMARK_SHORTCUT,
  DEFAULT_RECORD_SHORTCUT,
  ShortcutSettings as Settings,
  getShortcutSettings,
  setShortcutSettings,
  shortcutFromEvent,
  shortcutKeys,
} from './api';

function Keys({ shortcut }: { shortcut: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      {shortcutKeys(shortcut).map((key, index) => (
        <kbd
          key={index}
          className="min-w-[1.75rem] rounded-md border border-gray-300 bg-white px-1.5 py-0.5 text-center font-sans text-xs font-semibold text-gray-800 shadow-[0_1px_0_rgba(0,0,0,0.15)]"
        >
          {key}
        </kbd>
      ))}
    </span>
  );
}

type Which = 'record' | 'bookmark';

const ROWS: { which: Which; label: string; fallback: string }[] = [
  { which: 'record', label: 'Start or stop recording', fallback: DEFAULT_RECORD_SHORTCUT },
  { which: 'bookmark', label: 'Bookmark this moment', fallback: DEFAULT_BOOKMARK_SHORTCUT },
];

/** Settings for the system-wide recording and bookmark shortcuts. */
export function ShortcutSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [capturing, setCapturing] = useState<Which | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getShortcutSettings()
      .then(setSettings)
      .catch((error) => console.error('Failed to load shortcut settings:', error));
  }, []);

  const save = async (enabled: boolean, record: string, bookmark: string) => {
    setSaving(true);
    try {
      setSettings(await setShortcutSettings(enabled, record, bookmark));
      return true;
    } catch (error) {
      toast.error('Could not set that shortcut', { description: String(error) });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveKeys = (which: Which, keys: string) =>
    settings
      ? save(
          true,
          which === 'record' ? keys : settings.recordToggle,
          which === 'bookmark' ? keys : settings.bookmark
        )
      : Promise.resolve(false);

  // While capturing a new shortcut, the next key combination becomes it.
  useEffect(() => {
    if (!capturing || !settings) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        setCapturing(null);
        return;
      }
      const keys = shortcutFromEvent(event);
      if (!keys) return;
      const which = capturing;
      setCapturing(null);
      saveKeys(which, keys).then((ok) => ok && toast.success('Shortcut saved'));
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capturing, settings]);

  if (!settings) return null;

  const keysFor = (which: Which) => (which === 'record' ? settings.recordToggle : settings.bookmark);
  const conflict =
    settings.enabled && (!settings.registered || !settings.bookmarkRegistered);

  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="flex items-center justify-between">
        <div className="flex-1 pr-4">
          <div className="font-medium">Keyboard shortcuts that work anywhere</div>
          <div className="text-sm text-gray-600">
            Press them in any app, even when the window is closed to the tray. Bookmarks mark the
            moments that matter so the summary covers them.
          </div>
        </div>
        <Switch
          checked={settings.enabled}
          disabled={saving}
          onCheckedChange={(enabled) => save(enabled, settings.recordToggle, settings.bookmark)}
        />
      </div>

      {settings.enabled && (
        <div className="space-y-2">
          {ROWS.map(({ which, label, fallback }) => (
            <div key={which} className="flex flex-wrap items-center gap-3">
              <span className="w-48 text-sm text-gray-700">{label}</span>
              {capturing === which ? (
                <span className="rounded-md border border-dashed border-brand-teal bg-brand-teal/5 px-3 py-1 text-sm text-gray-700">
                  Press the new keys… <span className="text-gray-500">(Esc to cancel)</span>
                </span>
              ) : (
                <Keys shortcut={keysFor(which)} />
              )}
              <button
                type="button"
                disabled={saving}
                onClick={() => setCapturing((current) => (current === which ? null : which))}
                className="rounded-md border px-2.5 py-1 text-sm text-gray-700 hover:bg-gray-50"
              >
                {capturing === which ? 'Cancel' : 'Change'}
              </button>
              {keysFor(which) !== fallback && capturing !== which && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => saveKeys(which, fallback)}
                  className="text-sm text-gray-500 underline-offset-2 hover:text-gray-800 hover:underline"
                >
                  Reset
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {conflict && (
        <p className="text-sm text-amber-700">
          {!settings.registered && !settings.bookmarkRegistered
            ? 'These shortcuts aren\'t working right now'
            : !settings.registered
              ? 'The recording shortcut isn\'t working right now'
              : 'The bookmark shortcut isn\'t working right now'}
          : another app may be using these keys. Choose a different combination.
        </p>
      )}
    </div>
  );
}
