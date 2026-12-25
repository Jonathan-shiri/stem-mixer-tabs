import { Capacitor } from '@capacitor/core';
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

const FLAMENCO_META: Record<string, [string, string]> = {
  guitar: ['Guitarra (Guitar)', '#f59e0b'],
  vocals: ['Cante (Singing)', '#ec4899'],
  palmas: ['Palmas (Claps)', '#eab308'],
  cajon: ['Cajón & Zapateado', '#06b6d4'],
  bass: ['Bajo (Bass)', '#8b5cf6'],
  jaleo: ['Jaleo / Accomp.', '#10b981'],
};

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function streamStereoToNativeWav(
  jobId: string,
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): Promise<string> {
  const { path } = await MusiMixNative.beginAudioUpload({
    jobId,
    totalFrames: left.length,
    sampleRate,
  });
  const chunkFrames = 65536; // 256 KB raw PCM chunk per bridge call
  const pcmBuf = new Uint8Array(chunkFrames * 4);
  const view = new DataView(pcmBuf.buffer);
  for (let start = 0; start < left.length; start += chunkFrames) {
    const n = Math.min(chunkFrames, left.length - start);
    for (let i = 0; i < n; i++) {
      const sl = Math.max(-1, Math.min(1, left[start + i]));
      const sr = Math.max(-1, Math.min(1, right[start + i]));
      view.setInt16(i * 4, Math.round(sl * 32767), true);
      view.setInt16(i * 4 + 2, Math.round(sr * 32767), true);
    }
    const slice = n === chunkFrames ? pcmBuf : pcmBuf.subarray(0, n * 4);
    await MusiMixNative.appendAudioChunk({ jobId, base64: uint8ToBase64(slice) });
  }
  return path;
}

async function loadOfflineStemArrayBuffer(
  job: JobStatus,
  stemName: string
): Promise<ArrayBuffer | null> {
  const blobs = await getOfflineStemBlobs(job.job_id);
  const blob = blobs?.[stemName];
  if (blob) {
    return blob.arrayBuffer();
  }
  const stem = [...(job.stems || []), ...(job.flamenco_stems || [])].find(
    (s) => s.name === stemName
  );
  if (stem?.url.startsWith('native://')) {
    const fileSrc = Capacitor.convertFileSrc(stem.url.slice('native://'.length));
    const resp = await fetch(fileSrc);
    if (resp.ok) {
      return resp.arrayBuffer();
    }
  }
  return null;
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

  let fileBuf: ArrayBuffer | null = await file.arrayBuffer();
  let decoded: { left: Float32Array; right: Float32Array; sampleRate: number; duration: number } | null =
    await decodeAudioToStereo44k(fileBuf);
  fileBuf = null;
  const sampleRate = decoded.sampleRate;
  const duration = decoded.duration;

  job = { ...job, progress: 25, stage: 'Detecting rhythm & BPM...', duration };
  onProgress(job);

  const rhythmInfo = detectRhythmAndBpmOffline(decoded.left, decoded.right, sampleRate, mode, 'auto');

  if (isNativeAndroid()) {
    try {
      const check = await MusiMixNative.isAvailable();
      if (check.available && check.modelLoaded) {
        job = { ...job, status: 'separating', progress: 30, stage: 'Staging audio for background AI...' };
        onProgress(job);
        const inputPath = await streamStereoToNativeWav(
          jobId,
          decoded.left,
          decoded.right,
          sampleRate
        );
        // Release decoded PCM arrays from JS heap BEFORE running native ONNX
        decoded = null;

        const sub = await MusiMixNative.addListener('musimixProgress', (ev) => {
          job = { ...job, status: 'separating', progress: ev.progress, stage: ev.stage };
          onProgress(job);
        });
        try {
          const res = await MusiMixNative.separateAudioFile({ inputPath, jobId });
          const genericStems: StemInfo[] = ['vocals', 'guitar', 'bass', 'drums', 'piano', 'other'].map(
            (name) => {
              const [label, color] = GENERIC_META[name];
              return {
                name,
                label,
                color,
                url: `native://${res.stemFiles[name]}`,
                peaks: res.peaks?.[name] || [],
              };
            }
          );
          const flamencoStems: StemInfo[] = ['guitar', 'vocals', 'palmas', 'cajon', 'bass', 'jaleo'].map(
            (name) => {
              const [label, color] = FLAMENCO_META[name];
              return {
                name,
                label,
                color,
                url: `native://${res.stemFiles[name]}`,
                peaks: res.peaks?.[name] || [],
              };
            }
          );
          const readyJob: JobStatus = {
            ...job,
            status: 'ready',
            progress: 100,
            stage: 'On-device AI Demucs stems ready',
            bpm: rhythmInfo.bpm,
            raw_bpm: rhythmInfo.rawBpm,
            beat_offset: rhythmInfo.beatOffset,
            rhythm: rhythmInfo.rhythm,
            rhythm_label: rhythmInfo.rhythmLabel,
            duration: res.duration || duration,
            stems: genericStems,
            flamenco_stems: flamencoStems,
          };
          return saveOfflineJob(readyJob, {});
        } finally {
          await sub.remove();
        }
      }
    } catch (err) {
      console.warn('Native Android Demucs unavailable, using offline DSP fallback:', err);
      if (!decoded) {
        throw err instanceof Error ? err : new Error('On-device Demucs background separation failed');
      }
    }
  }

  const baseStemsData: Record<string, { left: Float32Array; right: Float32Array }> = {};
  const stemBlobs: Record<string, Blob> = {};

  job = {
    ...job,
    status: 'separating',
    progress: 48,
    stage: 'Separating stems offline via on-device DSP...',
  };
  onProgress(job);
  const bands = separateFallbackBandsOffline(decoded!.left, decoded!.right, sampleRate);
  decoded = null;
  Object.assign(baseStemsData, bands);
  for (const [name, ch] of Object.entries(bands)) {
    stemBlobs[name] = encodeWavBlob(ch.left, ch.right, sampleRate);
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
    stage: 'Offline stems & BPM ready',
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
  const buf = await loadOfflineStemArrayBuffer(job, 'guitar');
  if (!buf) {
    throw new Error('Offline guitar stem not found in device storage.');
  }
  const decoded = await decodeAudioToStereo44k(buf);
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
  const buf = await loadOfflineStemArrayBuffer(job, 'vocals');
  if (!buf) {
    throw new Error('Offline vocal stem not found in device storage.');
  }
  const decoded = await decodeAudioToStereo44k(buf);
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
  const buf =
    (await loadOfflineStemArrayBuffer(job, 'drums')) ??
    (await loadOfflineStemArrayBuffer(job, 'guitar'));
  if (!buf) return job;
  const decoded = await decodeAudioToStereo44k(buf);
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
  const blobs = (await getOfflineStemBlobs(job.job_id)) ?? {};
  return saveOfflineJob(updated, blobs);
}

export async function updateOfflineJobMetadata(job: JobStatus): Promise<JobStatus> {
  const blobs = (await getOfflineStemBlobs(job.job_id)) ?? {};
  return saveOfflineJob(job, blobs);
}

export async function exportOfflineMixWav(
  job: JobStatus,
  gains: Record<string, number>
): Promise<Blob> {
  const activeStemNames = Array.from(
    new Set(
      [...(job.stems || []), ...(job.flamenco_stems || [])]
        .map((s) => s.name)
        .filter((name) => (gains[name] ?? 0) > 0.001)
    )
  );
  if (activeStemNames.length === 0) {
    throw new Error('All stems are muted; unmute at least one stem to export.');
  }
  let mixL: Float32Array | null = null;
  let mixR: Float32Array | null = null;
  let sampleRate = 44100;

  for (const name of activeStemNames) {
    const buf = await loadOfflineStemArrayBuffer(job, name);
    if (!buf) continue;
    const audio = await decodeAudioToStereo44k(buf);
    sampleRate = audio.sampleRate;
    if (!mixL || !mixR) {
      mixL = new Float32Array(audio.left.length);
      mixR = new Float32Array(audio.right.length);
    }
    const g = gains[name] ?? 1.0;
    const len = Math.min(mixL.length, audio.left.length);
    for (let i = 0; i < len; i++) {
      mixL[i] += audio.left[i] * g;
      mixR[i] += audio.right[i] * g;
    }
  }
  if (!mixL || !mixR) {
    throw new Error('Offline audio stems not found for export.');
  }
  const maxLen = mixL.length;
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
