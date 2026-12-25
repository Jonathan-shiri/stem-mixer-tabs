import { Capacitor, registerPlugin } from '@capacitor/core';

export interface NativeSeparationResult {
  jobId: string;
  sampleRate: number;
  duration: number;
  stemPaths: Record<string, string>; // stemName -> base64 or file URI
}

export interface SharedMediaPayload {
  hasShare: boolean;
  kind?: 'url' | 'audio';
  url?: string;
  fileName?: string;
  mimeType?: string;
  base64?: string;
}

export interface MusiMixNativePlugin {
  isAvailable(): Promise<{ available: boolean; modelLoaded: boolean }>;
  getSavedServerUrl(): Promise<{ url: string }>;
  setSavedServerUrl(options: { url: string }): Promise<{ url: string }>;
  consumePendingShare(): Promise<SharedMediaPayload>;
  separateAudio(options: {
    audioBase64: string;
    sampleRate: number;
    channels: number;
    jobId: string;
  }): Promise<NativeSeparationResult>;
  addListener(
    eventName: 'musimixProgress',
    listenerFunc: (info: { stage: string; progress: number }) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: 'musimixShare',
    listenerFunc: (info: { ready: boolean }) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

export const MusiMixNative = registerPlugin<MusiMixNativePlugin>('MusiMixNative');

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}
