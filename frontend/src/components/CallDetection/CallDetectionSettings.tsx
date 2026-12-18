'use client';

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import {
  CallDetectionSettings as Settings,
  getCallDetectionSettings,
  setCallDetectionEnabled,
  unignoreCallApp,
} from './api';

export function CallDetectionSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);

  useEffect(() => {
    getCallDetectionSettings()
      .then(setSettings)
      .catch((error) => console.error('Failed to load call detection settings:', error));
  }, []);

  const update = async (action: () => Promise<Settings>) => {
    try {
      setSettings(await action());
    } catch (error) {
      toast.error('Could not save call detection settings', { description: String(error) });
    }
  };

  if (!settings) return null;

  return (
    <div className="p-4 border rounded-lg space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex-1 pr-4">
          <div className="font-medium">Ask to record when a call starts</div>
          <div className="text-sm text-gray-600">
            {settings.supported
              ? 'When Teams, Zoom, Google Meet or another app starts using your microphone, ask whether to record. Nothing is recorded until you say yes.'
              : 'Call detection is not available on this operating system yet.'}
          </div>
        </div>
        <Switch
          checked={settings.enabled && settings.supported}
          disabled={!settings.supported}
          onCheckedChange={(enabled) => update(() => setCallDetectionEnabled(enabled))}
        />
      </div>

      {settings.supported && settings.ignoredApps.length > 0 && (
        <div>
          <div className="text-sm font-medium text-gray-700 mb-2">Never ask for</div>
          <div className="flex flex-wrap gap-2">
            {settings.ignoredApps.map((app) => (
              <span
                key={app.id}
                className="inline-flex items-center gap-1 rounded-full border bg-gray-50 px-3 py-1 text-sm"
              >
                {app.name}
                <button
                  type="button"
                  aria-label={`Ask again for ${app.name}`}
                  onClick={() => update(() => unignoreCallApp(app.id))}
                  className="text-gray-500 hover:text-gray-800"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
