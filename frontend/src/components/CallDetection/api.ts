import { invoke } from '@tauri-apps/api/core';

export interface IgnoredCallApp {
  id: string;
  name: string;
}

export interface CallDetectionSettings {
  enabled: boolean;
  ignoredApps: IgnoredCallApp[];
  /** False on platforms where the app can't tell when a call starts. */
  supported: boolean;
}

export interface CallDetectedPayload {
  appId: string;
  appName: string;
}

export const getCallDetectionSettings = () =>
  invoke<CallDetectionSettings>('get_call_detection_settings');

export const setCallDetectionEnabled = (enabled: boolean) =>
  invoke<CallDetectionSettings>('set_call_detection_enabled', { enabled });

export const ignoreCallApp = (appId: string, appName: string) =>
  invoke<CallDetectionSettings>('ignore_call_app', { appId, appName });

export const unignoreCallApp = (appId: string) =>
  invoke<CallDetectionSettings>('unignore_call_app', { appId });
