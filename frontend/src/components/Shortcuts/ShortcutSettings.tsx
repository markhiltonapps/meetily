'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import {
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

/** Settings row for the system-wide start/stop recording shortcut. */
export function ShortcutSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getShortcutSettings()
      .then(setSettings)
      .catch((error) => console.error('Failed to load shortcut settings:', error));
  }, []);

  const save = async (enabled: boolean, keys: string) => {
    setSaving(true);
    try {
      setSettings(await setShortcutSettings(enabled, keys));
      return true;
    } catch (error) {
      toast.error('Could not set that shortcut', { description: String(error) });
      return false;
    } finally {
      setSaving(false);
    }
  };

  // While "recording" a new shortcut, the next key combination becomes it.
  useEffect(() => {
    if (!recording || !settings) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        setRecording(false);
        return;
      }
      const keys = shortcutFromEvent(event);
      if (!keys) return;
      setRecording(false);
      save(true, keys).then((ok) => ok && toast.success('Shortcut saved'));
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, settings]);

  if (!settings) return null;

  const conflict = settings.enabled && !settings.registered;

  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="flex items-center justify-between">
        <div className="flex-1 pr-4">
          <div className="font-medium">Start and stop recording from anywhere</div>
          <div className="text-sm text-gray-600">
            Press the shortcut in any app, even when the window is closed to the tray.
          </div>
        </div>
        <Switch
          checked={settings.enabled}
          disabled={saving}
          onCheckedChange={(enabled) => save(enabled, settings.recordToggle)}
        />
      </div>

      {settings.enabled && (
        <div className="flex flex-wrap items-center gap-3">
          {recording ? (
            <span className="rounded-md border border-dashed border-brand-teal bg-brand-teal/5 px-3 py-1 text-sm text-gray-700">
              Press the new keys… <span className="text-gray-500">(Esc to cancel)</span>
            </span>
          ) : (
            <Keys shortcut={settings.recordToggle} />
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => setRecording((value) => !value)}
            className="rounded-md border px-2.5 py-1 text-sm text-gray-700 hover:bg-gray-50"
          >
            {recording ? 'Cancel' : 'Change'}
          </button>
          {settings.recordToggle !== DEFAULT_RECORD_SHORTCUT && !recording && (
            <button
              type="button"
              disabled={saving}
              onClick={() => save(true, DEFAULT_RECORD_SHORTCUT)}
              className="text-sm text-gray-500 underline-offset-2 hover:text-gray-800 hover:underline"
            >
              Reset
            </button>
          )}
        </div>
      )}

      {conflict && (
        <p className="text-sm text-amber-700">
          The shortcut isn&apos;t working right now: another app may be using these keys. Choose a different
          combination.
        </p>
      )}
    </div>
  );
}
