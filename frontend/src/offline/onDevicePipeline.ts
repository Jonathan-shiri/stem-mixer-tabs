import type {
  GuitarTabResponse,
  JobStatus,
  MixerMode,
  RhythmType,
  StemInfo,
  TrackInfo,
  VocalAnalysisResponse,
} from '../types';
import {
  analyzeVocalsOffline,
  decodeAudioToStereo44k,
  deriveFlamencoStemsFromBase,
  detectRhythmAndBpmOffline,
  generateGuitarTabOffline,
  separateFallbackBandsOffline,
} from './dsp';
import { MusiMixNative, isNativeAndroid } from './nativeBridge';
import { fetchTrackAudioWav, resolveApiUrl } from '../api';
import {
  getOfflineStemBlobs,
  saveOfflineJob,
  saveOfflineTab,
  saveOfflineVocals,
} from './offlineLibrary';
import { computeWaveformPeaks, encodeWavBlob } from './wavEncode';

const GENERIC_META: Record<string, [string, string]> = {
  vocals: ['Vocals', '#ec4899'],
  guitar: ['Guitar', '#f59e0b'],
  bass: ['Bass', '#8b5cf6'],
  drums: ['Drums', '#06b6d4'],
  piano: ['Keys / Piano', '#10b981'],
  other: ['Other', '#64748b'],
};

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export async function processFileOfflineOnDevice(
  file: File,
  mode: MixerMode,
  onProgress: (job: JobStatus) => void,
  trackOverride?: TrackInfo
): Promise<JobStatus> {
  const title =
    trackOverride?.title ||
    file.name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim() ||
    'Local Track';
  const jobId = `offline-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const track: TrackInfo = trackOverride
    ? { ...trackOverride }
    : {
        id: jobId,
        title,
        artist: 'On-Device Offline',
        source_type: 'upload',
      };

  let job: JobStatus = {
    job_id: jobId,
    status: 'analyzing',
    progress: 10,
    stage: 'Decoding audio on device...',
    track,
    mode,
    rhythm: mode === 'flamenco' ? '12/8' : '4/4',
    rhythm_label:
      mode === 'flamenco'
        ? '12/8 (Compás: Bulerías / Soleá)'
        : '4/4 (Common / Tangos / Rumba)',
    beat_offset: 0,
    stems: [],
    flamenco_stems: [],
    has_guitar_tab: false,
    has_vocal_analysis: false,
    saved: true,
  };
  onProgress(job);

  const fileBuf = await file.arrayBuffer();
  const decoded = await decodeAudioToStereo44k(fileBuf);
  const { left, right, sampleRate, duration } = decoded;
  job = { ...job, progress: 25, stage: 'Detecting rhythm & BPM...', duration };
  onProgress(job);

  const rhythmInfo = detectRhythmAndBpmOffline(left, right, sampleRate, mode, 'auto');

  const baseStemsData: Record<string, { left: Float32Array; right: Float32Array }> = {};
  const stemBlobs: Record<string, Blob> = {};

  let usedNativeDemucs = false;
  if (isNativeAndroid()) {
    try {
      const check = await MusiMixNative.isAvailable();
      if (check.available && check.modelLoaded) {
        const sub = await MusiMixNative.addListener('musimixProgress', (ev) => {
          job = { ...job, status: 'separating', progress: ev.progress, stage: ev.stage };
          onProgress(job);
        });
        try {
          const wavBlob = encodeWavBlob(left, right, sampleRate);
          const wavB64 = arrayBufferToBase64(await wavBlob.arrayBuffer());
          const res = await MusiMixNative.separateAudio({
            audioBase64: wavB64,
            sampleRate,
            channels: 2,
            jobId,
          });
          for (const [name, b64] of Object.entries(res.stemPaths)) {
            const bytes = base64ToUint8Array(b64);
            const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'audio/wav' });
            stemBlobs[name] = blob;
            const stemDec = await decodeAudioToStereo44k(bytes.buffer as ArrayBuffer);
            baseStemsData[name] = { left: stemDec.left, right: stemDec.right };
          }
          usedNativeDemucs = Object.keys(baseStemsData).length >= 6;
        } finally {
          await sub.remove();
        }
      }
    } catch (err) {
      console.warn('Native Android Demucs unavailable, using offline DSP fallback:', err);
    }
  }

  if (!usedNativeDemucs) {
    job = {
      ...job,
      status: 'separating',
      progress: 48,
      stage: 'Separating stems offline via on-device DSP...',
    };
    onProgress(job);
    const bands = separateFallbackBandsOffline(left, right, sampleRate);
    Object.assign(baseStemsData, bands);
    for (const [name, ch] of Object.entries(bands)) {
      stemBlobs[name] = encodeWavBlob(ch.left, ch.right, sampleRate);
    }
  }

  job = { ...job, progress: 82, stage: 'Building Flamenco & Generic stem channels...' };
  onProgress(job);

  const genericStems: StemInfo[] = ['vocals', 'guitar', 'bass', 'drums', 'piano', 'other'].map(
    (name) => {
      const ch = baseStemsData[name];
      const [label, color] = GENERIC_META[name];
      return {
        name,
        label,
        color,
        url: `/offline/${jobId}/${name}.wav`,
        peaks: computeWaveformPeaks(ch.left, ch.right),
      };
    }
  );

  const { flamencoStems, extraBlobs } = deriveFlamencoStemsFromBase(
    baseStemsData,
    sampleRate,
    jobId
  );
  Object.assign(stemBlobs, extraBlobs);

  const readyJob: JobStatus = {
    ...job,
    status: 'ready',
    progress: 100,
    stage: usedNativeDemucs
      ? 'On-device AI Demucs stems ready'
      : 'Offline stems & BPM ready',
    bpm: rhythmInfo.bpm,
    raw_bpm: rhythmInfo.rawBpm,
    beat_offset: rhythmInfo.beatOffset,
    rhythm: rhythmInfo.rhythm,
    rhythm_label: rhythmInfo.rhythmLabel,
    duration,
    stems: genericStems,
    flamenco_stems: flamencoStems,
  };

  return saveOfflineJob(readyJob, stemBlobs);
}

export async function processRemoteTrackOfflineOnDevice(
  track: TrackInfo,
  mode: MixerMode,
  onProgress: (job: JobStatus) => void
): Promise<JobStatus> {
  const pendingId = `offline-fetch-${Date.now().toString(36)}`;
  const sourceLabel =
    track.source_type === 'youtube'
      ? 'YouTube'
      : track.source_type === 'instagram'
      ? 'Instagram'
      : 'Spotify';
  onProgress({
    job_id: pendingId,
    status: 'downloading',
    progress: 8,
    stage: `Fetching ${sourceLabel} audio from cloud fetcher (first request wakes free server)...`,
    track,
    mode,
    rhythm: mode === 'flamenco' ? '12/8' : '4/4',
    rhythm_label:
      mode === 'flamenco'
        ? '12/8 (Compás: Bulerías / Soleá)'
        : '4/4 (Common / Tangos / Rumba)',
    beat_offset: 0,
    stems: [],
    flamenco_stems: [],
    has_guitar_tab: false,
    has_vocal_analysis: false,
    saved: true,
  });

  const audioBlob = await fetchTrackAudioWav(track);
  const ext = audioBlob.type.includes('mpeg') ? 'mp3' : 'wav';
  const file = new File([audioBlob], `${track.title}.${ext}`, {
    type: audioBlob.type || 'audio/mpeg',
  });
  return processFileOfflineOnDevice(file, mode, onProgress, track);
}

export async function generateTabsOfflineForJob(
  job: JobStatus,
  options: {
    tuning: 'standard' | 'drop_d';
    sensitivity: number;
    quantize_subdivision: 8 | 16;
    mode: MixerMode;
    rhythm: RhythmType;
  }
): Promise<GuitarTabResponse> {
  const blobs = await getOfflineStemBlobs(job.job_id);
  const guitarBlob = blobs?.guitar;
  if (!guitarBlob) {
    throw new Error('Offline guitar stem not found in device storage.');
  }
  const decoded = await decodeAudioToStereo44k(await guitarBlob.arrayBuffer());
  const tab = await generateGuitarTabOffline(
    job.job_id,
    decoded.left,
    decoded.right,
    decoded.sampleRate,
    job.bpm || 120,
    job.beat_offset || 0,
    decoded.duration,
    options
  );
  await saveOfflineTab(job.job_id, tab);
  return tab;
}

export async function analyzeVocalsOfflineForJob(
  job: JobStatus,
  options: {
    mode: MixerMode;
    sensitivity: number;
    rhythm: RhythmType;
  }
): Promise<VocalAnalysisResponse> {
  const blobs = await getOfflineStemBlobs(job.job_id);
  const vocalBlob = blobs?.vocals;
  if (!vocalBlob) {
    throw new Error('Offline vocal stem not found in device storage.');
  }
  const decoded = await decodeAudioToStereo44k(await vocalBlob.arrayBuffer());
  const res = analyzeVocalsOffline(
    job.job_id,
    decoded.left,
    decoded.right,
    decoded.sampleRate,
    job.bpm || 120,
    job.beat_offset || 0,
    options.mode,
    options.sensitivity,
    options.rhythm
  );
  await saveOfflineVocals(job.job_id, res);
  return res;
}

export async function recalibrateRhythmOfflineForJob(
  job: JobStatus,
  rhythm: 'auto' | RhythmType,
  mode: MixerMode
): Promise<JobStatus> {
  const blobs = await getOfflineStemBlobs(job.job_id);
  const srcBlob = blobs?.drums ?? blobs?.guitar;
  if (!srcBlob) return job;
  const decoded = await decodeAudioToStereo44k(await srcBlob.arrayBuffer());
  const info = detectRhythmAndBpmOffline(
    decoded.left,
    decoded.right,
    decoded.sampleRate,
    mode,
    rhythm
  );
  const updated: JobStatus = {
    ...job,
    bpm: info.bpm,
    raw_bpm: info.rawBpm,
    beat_offset: info.beatOffset,
    rhythm: info.rhythm,
    rhythm_label: info.rhythmLabel,
  };
  return saveOfflineJob(updated, blobs!);
}

export async function updateOfflineJobMetadata(job: JobStatus): Promise<JobStatus> {
  const blobs = (await getOfflineStemBlobs(job.job_id)) ?? {};
  return saveOfflineJob(job, blobs);
}

export async function exportOfflineMixWav(
  jobId: string,
  gains: Record<string, number>
): Promise<Blob> {
  const blobs = await getOfflineStemBlobs(jobId);
  if (!blobs) {
    throw new Error('Offline audio stems not found for export.');
  }
  const activeEntries = Object.entries(blobs).filter(([name]) => (gains[name] ?? 0) > 0.001);
  if (activeEntries.length === 0) {
    throw new Error('All stems are muted; unmute at least one stem to export.');
  }
  const decodedList = await Promise.all(
    activeEntries.map(async ([name, blob]) => ({
      gain: gains[name] ?? 1.0,
      audio: await decodeAudioToStereo44k(await blob.arrayBuffer()),
    }))
  );
  const sampleRate = decodedList[0].audio.sampleRate;
  const maxLen = decodedList.reduce((m, item) => Math.max(m, item.audio.left.length), 0);
  const mixL = new Float32Array(maxLen);
  const mixR = new Float32Array(maxLen);
  for (const { gain, audio } of decodedList) {
    const len = audio.left.length;
    for (let i = 0; i < len; i++) {
      mixL[i] += audio.left[i] * gain;
      mixR[i] += audio.right[i] * gain;
    }
  }
  for (let i = 0; i < maxLen; i++) {
    if (mixL[i] > 0.98 || mixL[i] < -0.98) mixL[i] = Math.tanh(mixL[i]);
    if (mixR[i] > 0.98 || mixR[i] < -0.98) mixR[i] = Math.tanh(mixR[i]);
  }
  return encodeWavBlob(mixL, mixR, sampleRate);
}

export async function downloadServerJobToOffline(job: JobStatus): Promise<JobStatus> {
  const offlineId = job.job_id.startsWith('offline-') ? job.job_id : `offline-${job.job_id}`;
  const allStems = [...(job.stems || []), ...(job.flamenco_stems || [])];
  const seen = new Set<string>();
  const blobs: Record<string, Blob> = {};
  for (const s of allStems) {
    if (seen.has(s.name)) continue;
    seen.add(s.name);
    const resp = await fetch(resolveApiUrl(s.url));
    if (resp.ok) {
      blobs[s.name] = await resp.blob();
    }
  }
  const rewrite = (stems: StemInfo[] = []): StemInfo[] =>
    stems.map((s) => ({ ...s, url: `/offline/${offlineId}/${s.name}.wav` }));
  const offlineJob: JobStatus = {
    ...job,
    job_id: offlineId,
    saved: true,
    stems: rewrite(job.stems),
    flamenco_stems: rewrite(job.flamenco_stems),
  };
  return saveOfflineJob(offlineJob, blobs);
}
