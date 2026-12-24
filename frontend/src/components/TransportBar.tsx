import React from 'react';
import {
  Activity,
  Download,
  Gauge,
  Minus,
  Pause,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Square,
  Timer,
} from 'lucide-react';
import type { RhythmType, TrackInfo } from '../types';

interface TransportBarProps {
  track: TrackInfo | null;
  isPlaying: boolean;
  isReady: boolean;
  isLoadingAudio: boolean;
  currentTime: number;
  duration: number;
  baseBpm: number;
  targetBpm: number;
  rhythm: RhythmType;
  rhythmLabel: string;
  isDetectingRhythm: boolean;
  hasTransposedStems: boolean;
  metronome: boolean;
  loopEnabled: boolean;
  loopStart: number;
  loopEnd: number;
  isExporting: boolean;
  onTogglePlay: () => void;
  onStop: () => void;
  onSeek: (timeSec: number) => void;
  onChangeTargetBpm: (bpm: number) => void;
  onSelectRhythm: (rhythm: 'auto' | RhythmType) => void;
  onResetAllKeys: () => void;
  onToggleMetronome: () => void;
  onSetLoopStart: () => void;
  onSetLoopEnd: () => void;
  onToggleLoop: () => void;
  onExportMix: () => void;
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const mins = Math.floor(sec / 60);
  const secs = Math.floor(sec % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export const TransportBar: React.FC<TransportBarProps> = ({
  track,
  isPlaying,
  isReady,
  isLoadingAudio,
  currentTime,
  duration,
  baseBpm,
  targetBpm,
  rhythm,
  rhythmLabel,
  isDetectingRhythm,
  hasTransposedStems,
  metronome,
  loopEnabled,
  loopStart,
  loopEnd,
  isExporting,
  onTogglePlay,
  onStop,
  onSeek,
  onChangeTargetBpm,
  onSelectRhythm,
  onResetAllKeys,
  onToggleMetronome,
  onSetLoopStart,
  onSetLoopEnd,
  onToggleLoop,
  onExportMix,
}) => {
  const speedRatio = baseBpm > 0 ? targetBpm / baseBpm : 1;
  const minBpm = Math.max(40, Math.round(baseBpm * 0.45));
  const maxBpm = Math.min(280, Math.round(baseBpm * 1.9));

  return (
    <div className="rounded-2xl border border-zinc-800 bg-zinc-900/90 p-4 shadow-xl">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        {/* Track Identity & Transport Buttons */}
        <div className="flex items-center gap-3.5 min-w-0">
          {track?.cover_url ? (
            <img
              src={track.cover_url}
              alt={track.title}
              className="h-12 w-12 shrink-0 rounded-xl object-cover ring-1 ring-white/10"
            />
          ) : (
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-zinc-800 text-zinc-400">
              <Gauge size={20} />
            </div>
          )}

          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-bold text-white">
              {track ? track.title : 'Select or upload a song to begin'}
            </div>
            <div className="truncate text-xs text-zinc-400">
              {track
                ? track.artist
                : 'Paste a Spotify song/playlist link or drop an audio file'}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!isReady || isLoadingAudio}
              onClick={onTogglePlay}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-500 text-zinc-950 shadow-lg shadow-emerald-500/25 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-600"
              title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            >
              {isPlaying ? (
                <Pause size={20} fill="currentColor" />
              ) : (
                <Play size={20} fill="currentColor" className="ml-0.5" />
              )}
            </button>
            <button
              type="button"
              disabled={!isReady || isLoadingAudio}
              onClick={onStop}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-zinc-800 text-zinc-300 transition hover:bg-zinc-700 disabled:opacity-40"
              title="Stop & return to start"
            >
              <Square size={14} fill="currentColor" />
            </button>
          </div>
        </div>

        {/* Rhythm Meter + Tempo / BPM Controls */}
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-zinc-800/80 bg-zinc-950/70 px-3.5 py-2.5">
          {/* Rhythm / Time Signature Detection */}
          <div className="flex flex-col gap-0.5">
            <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-zinc-500">
              <Activity size={10} className="text-amber-400" />
              Rhythm
            </span>
            <div className="flex items-center gap-1">
              <select
                disabled={!isReady || isDetectingRhythm}
                value={rhythm}
                onChange={(e) => onSelectRhythm(e.target.value as RhythmType)}
                title={rhythmLabel}
                className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs font-semibold text-amber-300 focus:border-amber-500 focus:outline-none disabled:opacity-40"
              >
                <option value="4/4">4/4 Common</option>
                <option value="3/4">3/4 Fandango</option>
                <option value="6/8">6/8 Compound</option>
                <option value="12/8">12/8 Compás</option>
              </select>
              <button
                type="button"
                disabled={!isReady || isDetectingRhythm}
                onClick={() => onSelectRhythm('auto')}
                className="rounded-md bg-zinc-800 px-1.5 py-1 text-[10px] font-semibold text-zinc-300 hover:bg-zinc-700 disabled:opacity-40"
                title="Auto-detect song rhythm & calibrate BPM"
              >
                {isDetectingRhythm ? '...' : 'Auto'}
              </button>
            </div>
          </div>

          <div className="h-7 w-px bg-zinc-800 hidden sm:block" />

          {/* BPM Control */}
          <div className="flex items-center gap-2">
            <Gauge size={16} className="text-emerald-400" />
            <div className="flex flex-col">
              <span className="text-[10px] uppercase tracking-wider text-zinc-500">
                Tempo (BPM)
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!isReady}
                  onClick={() =>
                    onChangeTargetBpm(Math.max(minBpm, Math.round(targetBpm - 5)))
                  }
                  className="rounded bg-zinc-800 p-1 text-zinc-300 hover:bg-zinc-700 disabled:opacity-40"
                  title="-5 BPM"
                >
                  <Minus size={12} />
                </button>
                <input
                  type="number"
                  disabled={!isReady}
                  min={minBpm}
                  max={maxBpm}
                  value={Math.round(targetBpm)}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (Number.isFinite(val) && val >= 20) {
                      onChangeTargetBpm(Math.max(minBpm, Math.min(maxBpm, val)));
                    }
                  }}
                  className="w-14 rounded-md border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-center font-mono text-sm font-bold text-white focus:border-emerald-500 focus:outline-none disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={!isReady}
                  onClick={() =>
                    onChangeTargetBpm(Math.min(maxBpm, Math.round(targetBpm + 5)))
                  }
                  className="rounded bg-zinc-800 p-1 text-zinc-300 hover:bg-zinc-700 disabled:opacity-40"
                  title="+5 BPM"
                >
                  <Plus size={12} />
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-1 min-w-[130px]">
            <div className="flex items-center justify-between text-[10px] font-mono text-zinc-400">
              <span>Orig: {baseBpm.toFixed(1)}</span>
              <span className="text-emerald-400">
                {Math.round(speedRatio * 100)}%
              </span>
            </div>
            <input
              type="range"
              disabled={!isReady}
              min={minBpm}
              max={maxBpm}
              step={1}
              value={Math.round(targetBpm)}
              onChange={(e) => onChangeTargetBpm(Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-emerald-400 disabled:opacity-40"
            />
          </div>

          {/* Quick speed presets */}
          <div className="flex items-center gap-1">
            {[0.5, 0.75, 1.0, 1.25].map((ratio) => (
              <button
                key={ratio}
                type="button"
                disabled={!isReady}
                onClick={() => onChangeTargetBpm(Math.round(baseBpm * ratio))}
                className={`rounded-md px-2 py-1 text-xs font-mono font-semibold transition ${
                  Math.abs(speedRatio - ratio) < 0.02
                    ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/50'
                    : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'
                } disabled:opacity-40`}
              >
                {ratio}x
              </button>
            ))}
            {Math.abs(speedRatio - 1) > 0.01 && (
              <button
                type="button"
                onClick={() => onChangeTargetBpm(Math.round(baseBpm))}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                title="Reset tempo to original BPM"
              >
                <RotateCcw size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Click, Loop, Keys Reset & Export */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!isReady}
            onClick={onToggleMetronome}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-semibold transition ${
              metronome
                ? 'bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-500/50'
                : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'
            } disabled:opacity-40`}
            title={`Toggle ${rhythm} metronome click`}
          >
            <Timer size={14} />
            Click
          </button>

          {hasTransposedStems && (
            <button
              type="button"
              onClick={onResetAllKeys}
              className="flex items-center gap-1 rounded-lg bg-amber-500/15 px-2.5 py-2 text-xs font-semibold text-amber-300 ring-1 ring-amber-500/40 hover:bg-amber-500/25"
              title="Reset all per-stem keys back to 0 st"
            >
              <RotateCcw size={12} />
              Reset Keys
            </button>
          )}

          <div className="flex items-center rounded-lg bg-zinc-800 p-0.5 text-xs">
            <button
              type="button"
              disabled={!isReady}
              onClick={onSetLoopStart}
              className="rounded-md px-2 py-1.5 font-mono text-zinc-300 hover:bg-zinc-700 disabled:opacity-40"
              title={`Set Loop A (${formatTime(loopStart)})`}
            >
              A: {formatTime(loopStart)}
            </button>
            <button
              type="button"
              disabled={!isReady}
              onClick={onSetLoopEnd}
              className="rounded-md px-2 py-1.5 font-mono text-zinc-300 hover:bg-zinc-700 disabled:opacity-40"
              title={`Set Loop B (${formatTime(loopEnd)})`}
            >
              B: {formatTime(loopEnd)}
            </button>
            <button
              type="button"
              disabled={!isReady}
              onClick={onToggleLoop}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1.5 font-semibold transition ${
                loopEnabled
                  ? 'bg-emerald-500 text-zinc-950'
                  : 'text-zinc-400 hover:text-white'
              } disabled:opacity-40`}
              title="Toggle A-B Loop"
            >
              <Repeat size={13} />
              Loop
            </button>
          </div>

          <button
            type="button"
            disabled={!isReady || isExporting}
            onClick={onExportMix}
            className="flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-2 text-xs font-bold text-zinc-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
            title="Download your custom mix (including per-stem keys & BPM)"
          >
            <Download size={14} />
            {isExporting ? 'Exporting...' : 'Export Mix'}
          </button>
        </div>
      </div>

      {/* Master Timeline Scrubber */}
      <div className="mt-3.5 flex items-center gap-3">
        <span className="w-11 text-right font-mono text-xs text-zinc-400">
          {formatTime(currentTime)}
        </span>
        <input
          type="range"
          disabled={!isReady || duration <= 0}
          min={0}
          max={duration || 100}
          step={0.05}
          value={currentTime}
          onChange={(e) => onSeek(Number(e.target.value))}
          className="h-2 flex-1 cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-emerald-400 disabled:opacity-40"
        />
        <span className="w-11 font-mono text-xs text-zinc-400">
          {formatTime(duration)}
        </span>
      </div>
    </div>
  );
};
