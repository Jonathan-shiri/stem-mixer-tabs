import type {
  GuitarTabResponse,
  JobStatus,
  MixerMode,
  MixerSettings,
  ResolveUrlResponse,
  RhythmType,
  TrackInfo,
  VocalAnalysisResponse,
} from './types';

const SERVER_URL_KEY = 'musimix_server_url';

export function getApiBaseUrl(): string {
  try {
    return (localStorage.getItem(SERVER_URL_KEY) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function setApiBaseUrl(url: string): void {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean) localStorage.setItem(SERVER_URL_KEY, clean);
    else localStorage.removeItem(SERVER_URL_KEY);
  } catch {
    // ignore storage errors
  }
}

export function resolveApiUrl(path: string): string {
  if (path.startsWith('blob:') || path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  const base = getApiBaseUrl();
  return base ? `${base}${path}` : path;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(resolveApiUrl(url), init);
  if (!resp.ok) {
    let msg = `Request failed (${resp.status})`;
    try {
      const data = await resp.json();
      if (data?.detail) msg = data.detail;
    } catch {
      // ignore non-json body
    }
    throw new Error(msg);
  }
  return resp.json() as Promise<T>;
}

export function resolveSpotifyUrl(url: string): Promise<ResolveUrlResponse> {
  return requestJson<ResolveUrlResponse>('/api/spotify/resolve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
}

export function processTrack(
  track: TrackInfo,
  mode: MixerMode = 'generic'
): Promise<JobStatus> {
  return requestJson<JobStatus>('/api/jobs/process', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ track, mode }),
  });
}

export async function fetchTrackAudioWav(track: TrackInfo): Promise<Blob> {
  const resp = await fetch(resolveApiUrl('/api/audio/fetch'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ track, mode: 'generic' }),
  });
  if (!resp.ok) {
    let msg = `Audio fetch failed (${resp.status})`;
    try {
      const data = await resp.json();
      if (data?.detail) msg = data.detail;
    } catch {
      // ignore non-json error
    }
    throw new Error(msg);
  }
  return resp.blob();
}

export function uploadAudioFile(
  file: File,
  mode: MixerMode = 'generic'
): Promise<JobStatus> {
  const form = new FormData();
  form.append('file', file);
  form.append('mode', mode);
  return requestJson<JobStatus>('/api/jobs/upload', {
    method: 'POST',
    body: form,
  });
}

export function getJobStatus(jobId: string): Promise<JobStatus> {
  return requestJson<JobStatus>(`/api/jobs/${jobId}`);
}

export function listJobs(): Promise<JobStatus[]> {
  return requestJson<JobStatus[]>('/api/jobs');
}

export function switchJobMode(
  jobId: string,
  mode: MixerMode
): Promise<JobStatus> {
  return requestJson<JobStatus>(`/api/jobs/${jobId}/mode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
}

export function updateJobRhythm(
  jobId: string,
  rhythm: 'auto' | RhythmType,
  mode: MixerMode
): Promise<JobStatus> {
  return requestJson<JobStatus>(`/api/jobs/${jobId}/rhythm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rhythm, mode }),
  });
}

export function syncBeatGrid(
  jobId: string,
  patch: { beat_offset?: number; bpm?: number }
): Promise<JobStatus> {
  return requestJson<JobStatus>(`/api/jobs/${jobId}/beat-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export function saveJob(
  jobId: string,
  settings?: MixerSettings
): Promise<JobStatus> {
  return requestJson<JobStatus>(`/api/jobs/${jobId}/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: settings ? JSON.stringify(settings) : undefined,
  });
}

export function deleteJob(jobId: string): Promise<{ deleted: string }> {
  return requestJson<{ deleted: string }>(`/api/jobs/${jobId}`, {
    method: 'DELETE',
  });
}

export function generateGuitarTab(
  jobId: string,
  options: {
    tuning: 'standard' | 'drop_d';
    sensitivity: number;
    quantize_subdivision: 8 | 16;
    mode: MixerMode;
    rhythm?: RhythmType;
    bpm_override?: number;
  }
): Promise<GuitarTabResponse> {
  return requestJson<GuitarTabResponse>(`/api/jobs/${jobId}/tabs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
}

export function analyzeVocals(
  jobId: string,
  options: {
    mode: MixerMode;
    sensitivity: number;
    rhythm?: RhythmType;
    bpm_override?: number;
  }
): Promise<VocalAnalysisResponse> {
  return requestJson<VocalAnalysisResponse>(`/api/jobs/${jobId}/vocals/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
}

export async function exportCustomMix(
  jobId: string,
  gains: Record<string, number>,
  speedRatio: number,
  format: 'wav' | 'mp3' = 'mp3',
  pitchSemitones: Record<string, number> = {}
): Promise<Blob> {
  const resp = await fetch(resolveApiUrl(`/api/jobs/${jobId}/export`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      gains,
      pitch_semitones: pitchSemitones,
      speed_ratio: speedRatio,
      format,
    }),
  });
  if (!resp.ok) {
    let msg = `Export failed (${resp.status})`;
    try {
      const data = await resp.json();
      if (data?.detail) msg = data.detail;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return resp.blob();
}
