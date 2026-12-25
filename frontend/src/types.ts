export type StemName =
  | 'vocals'
  | 'guitar'
  | 'bass'
  | 'drums'
  | 'piano'
  | 'other'
  | 'palmas'
  | 'cajon'
  | 'jaleo'
  | string;

export type MixerMode = 'generic' | 'flamenco';
export type RhythmType = '4/4' | '3/4' | '6/8' | '12/8';

export interface TrackInfo {
  id: string;
  title: string;
  artist: string;
  album?: string | null;
  duration_ms?: number | null;
  cover_url?: string | null;
  spotify_url?: string | null;
  youtube_url?: string | null;
  instagram_url?: string | null;
  media_url?: string | null;
  source_type: 'spotify' | 'youtube' | 'instagram' | 'tiktok' | 'soundcloud' | 'upload';
}

export interface ResolveUrlResponse {
  kind: 'track' | 'playlist' | 'album';
  title: string;
  cover_url?: string | null;
  tracks: TrackInfo[];
}

export interface StemInfo {
  name: StemName;
  label: string;
  color: string;
  url: string;
  peaks: number[];
}

export interface ChannelState {
  volume: number; // 0..1.5 (1.0 = unity)
  pan: number; // -1..1
  muted: boolean;
  solo: boolean;
  pitchSemitones: number; // -6..+6 per stem/mix
}

export interface PersistedChannelConfig {
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  pitch_semitones: number;
}

export interface MixerSettings {
  mode: MixerMode;
  channels: Record<string, PersistedChannelConfig>;
  target_bpm?: number | null;
  pitch_semitones: number;
}

export interface JobStatus {
  job_id: string;
  status: 'queued' | 'downloading' | 'separating' | 'analyzing' | 'ready' | 'error';
  progress: number;
  stage: string;
  error?: string | null;
  track: TrackInfo;
  mode: MixerMode;
  rhythm: RhythmType;
  rhythm_label: string;
  bpm?: number | null;
  raw_bpm?: number | null;
  beat_offset: number;
  duration?: number | null;
  stems: StemInfo[];
  flamenco_stems: StemInfo[];
  has_guitar_tab: boolean;
  has_vocal_analysis?: boolean;
  saved?: boolean;
  mixer_settings?: MixerSettings | null;
}

export interface TabNote {
  time: number;
  duration: number;
  measure: number;
  beat: number;
  string: number; // 1 = high e, 6 = low E
  fret: number;
  midi: number;
  note_name: string;
  velocity: number;
}

export interface TabMeasure {
  index: number;
  start_time: number;
  end_time: number;
  chord?: string | null;
  notes: TabNote[];
}

export interface GuitarTabResponse {
  job_id: string;
  mode: MixerMode;
  tuning: 'standard' | 'drop_d';
  tuning_label: string;
  bpm: number;
  time_signature: string;
  beats_per_measure: number;
  chords_used: string[];
  detected_scale: string;
  cadence?: string | null;
  measures: TabMeasure[];
  ascii_tab: string;
  note_count: number;
}

export interface VocalContourPoint {
  time: number;
  hz?: number | null;
  midi?: number | null;
  note_name?: string | null;
  cents: number;
}

export interface VocalNote {
  time: number;
  end_time: number;
  duration: number;
  measure: number;
  midi: number;
  note_name: string;
  avg_hz: number;
  cents_offset: number;
  vibrato_cents: number;
  confidence: number;
}

export interface VocalAnalysisResponse {
  job_id: string;
  mode: MixerMode;
  bpm: number;
  time_signature: string;
  lowest_note?: string | null;
  highest_note?: string | null;
  dominant_notes: string[];
  detected_scale: string;
  note_count: number;
  notes: VocalNote[];
  contour: VocalContourPoint[];
}
