import { Capacitor, registerPlugin } from '@capacitor/core';

export interface NativeSeparationResult {
  jobId: string;
  sampleRate: number;
  duration: number;
  stemFiles: Record<string, string>; // stemName -> native absolute file path
  peaks: Record<string, number[]>;
}

export interface SharedMediaPayload {
  hasShare: boolean;
  kind?: 'url' | 'audio';
  url?: string;
  filePath?: string;
  fileName?: string;
  mimeType?: string;
}

export interface MusiMixNativePlugin {
  isAvailable(): Promise<{ available: boolean; modelLoaded: boolean }>;
  getSavedServerUrl(): Promise<{ url: string }>;
  setSavedServerUrl(options: { url: string }): Promise<{ url: string }>;
  consumePendingShare(): Promise<SharedMediaPayload>;
  beginAudioUpload(options: {
    jobId: string;
    totalFrames: number;
    sampleRate: number;
  }): Promise<{ path: string }>;
  appendAudioChunk(options: { jobId: string; base64: string }): Promise<void>;
  separateAudioFile(options: {
    inputPath: string;
    jobId: string;
  }): Promise<NativeSeparationResult>;
  deleteNativeJob(options: { jobId: string }): Promise<void>;
  deleteCacheFile(options: { filePath: string }): Promise<void>;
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
