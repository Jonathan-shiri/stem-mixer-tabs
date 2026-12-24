import React, { useMemo } from 'react';
import {
  AudioLines,
  Drum,
  Guitar,
  Hand,
  Mic2,
  Minus,
  Music2,
  Piano,
  Plus,
  Sparkles,
} from 'lucide-react';
import type { ChannelState, StemInfo } from '../types';

interface ChannelStripProps {
  stem: StemInfo;
  channel: ChannelState;
  anySolo: boolean;
  level: number;
  currentTime: number;
  duration: number;
  loopEnabled: boolean;
  loopStart: number;
  loopEnd: number;
  onChange: (next: Partial<ChannelState>) => void;
  onSeek: (timeSec: number) => void;
}

function StemIcon({ name, color }: { name: string; color: string }) {
  const props = { size: 16, style: { color } };
  switch (name) {
    case 'vocals':
      return <Mic2 {...props} />;
    case 'guitar':
      return <Guitar {...props} />;
    case 'drums':
    case 'cajon':
      return <Drum {...props} />;
    case 'palmas':
      return <Hand {...props} />;
    case 'jaleo':
      return <Sparkles {...props} />;
    case 'piano':
      return <Piano {...props} />;
    case 'bass':
      return <Music2 {...props} />;
    default:
      return <AudioLines {...props} />;
  }
}

function formatDb(vol: number): string {
  if (vol <= 0.001) return '-∞ dB';
  const db = 20 * Math.log10(vol);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export const ChannelStrip: React.FC<ChannelStripProps> = React.memo(({
  stem,
  channel,
  anySolo,
  level,
  currentTime,
  duration,
  loopEnabled,
  loopStart,
  loopEnd,
  onChange,
  onSeek,
}) => {
  const isAudible = !channel.muted && (!anySolo || channel.solo);
  const progressPct = duration > 0 ? (currentTime / duration) * 100 : 0;
  const loopStartPct = duration > 0 ? (loopStart / duration) * 100 : 0;
  const loopEndPct = duration > 0 ? (loopEnd / duration) * 100 : 100;
  const pitch = channel.pitchSemitones ?? 0;

  const waveformBars = useMemo(() => {
    const volScale = Math.min(1.25, Math.max(0.15, channel.volume));
    const barColor = isAudible ? stem.color : '#52525b';
    return stem.peaks.map((peak, idx) => {
      const barHeight = Math.min(100, Math.max(10, Math.round(peak * 100 * volScale)));
      return (
        <div
          key={idx}
          className="flex-1 rounded-full"
          style={{
            height: `${barHeight}%`,
            backgroundColor: barColor,
          }}
        />
      );
    });
  }, [stem.peaks, stem.color, channel.volume, isAudible]);

  const handleWaveformClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * duration);
  };

  // Mutually exclusive Mute & Solo so M and S never clash
  const handleToggleMute = () => {
    if (channel.muted) {
      onChange({ muted: false });
    } else {
      onChange({ muted: true, solo: false });
    }
  };

  const handleToggleSolo = () => {
    if (channel.solo) {
      onChange({ solo: false });
    } else {
      onChange({ solo: true, muted: false });
    }
  };

  return (
    <div
      className={`group flex flex-col gap-2.5 rounded-xl border px-3.5 py-3 transition-colors xl:flex-row xl:items-center xl:gap-4 ${
        isAudible
          ? 'border-zinc-800/90 bg-zinc-900/75 hover:border-zinc-700'
          : 'border-zinc-900 bg-zinc-950/60 opacity-60'
      }`}
    >
      {/* Left: Stem badge + non-clashing M/S */}
      <div className="flex w-full items-center justify-between gap-2 xl:w-52 xl:shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10"
            style={{ backgroundColor: `${stem.color}20` }}
          >
            <StemIcon name={stem.name} color={stem.color} />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-zinc-100">
              {stem.label}
            </div>
            <div className="text-[11px] font-mono text-zinc-400">
              {Math.round(channel.volume * 100)}% ({formatDb(channel.volume)})
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            title={channel.muted ? 'Unmute stem' : 'Mute stem (clears Solo)'}
            onClick={handleToggleMute}
            className={`h-7 w-7 rounded-md text-xs font-bold transition ${
              channel.muted
                ? 'bg-rose-500 text-white shadow-sm shadow-rose-500/30'
                : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'
            }`}
          >
            M
          </button>
          <button
            type="button"
            title={channel.solo ? 'Unsolo stem' : 'Solo stem (clears Mute)'}
            onClick={handleToggleSolo}
            className={`h-7 w-7 rounded-md text-xs font-bold transition ${
              channel.solo
                ? 'bg-amber-500 text-zinc-950 shadow-sm shadow-amber-500/30'
                : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'
            }`}
          >
            S
          </button>
        </div>
      </div>

      {/* Middle: Interactive Waveform + VU Meter */}
      <div className="flex flex-1 items-center gap-2.5 min-w-0">
        <div
          className="hidden h-10 w-2 shrink-0 overflow-hidden rounded-full bg-zinc-950 p-[1px] sm:flex sm:flex-col-reverse"
          title="Live signal level"
        >
          <div
            className="w-full rounded-full transition-all duration-75"
            style={{
              height: `${Math.min(100, Math.round(level * 100))}%`,
              backgroundColor: level > 0.88 ? '#f43f5e' : stem.color,
            }}
          />
        </div>

        <div
          onClick={handleWaveformClick}
          className="relative flex h-11 flex-1 cursor-pointer items-center gap-[1.5px] overflow-hidden rounded-lg bg-zinc-950/90 px-2 py-1.5 ring-1 ring-inset ring-zinc-800/70"
          title="Click anywhere to seek"
        >
          {loopEnabled && loopEnd > loopStart && (
            <div
              className="pointer-events-none absolute inset-y-0 bg-emerald-500/12 border-x border-emerald-400/50"
              style={{
                left: `${loopStartPct}%`,
                width: `${Math.max(0.5, loopEndPct - loopStartPct)}%`,
              }}
            />
          )}

          {waveformBars}

          {/* Unplayed progress dim mask (avoids re-styling 180 bars per frame) */}
          <div
            className="pointer-events-none absolute inset-y-0 right-0 bg-zinc-950/60"
            style={{ left: `${progressPct}%` }}
          />

          <div
            className="pointer-events-none absolute inset-y-0 w-[2px] bg-white shadow-[0_0_8px_rgba(255,255,255,0.8)]"
            style={{ left: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* Right: Volume, Pan, and Per-Mix Key */}
      <div className="flex w-full flex-wrap items-center gap-3 xl:w-80 xl:shrink-0">
        <div className="flex flex-1 min-w-[110px] flex-col gap-1">
          <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500">
            <span>Vol</span>
            <button
              type="button"
              onClick={() => onChange({ volume: 1.0 })}
              className="hover:text-zinc-300"
              title="Reset volume to 100%"
            >
              Reset
            </button>
          </div>
          <input
            type="range"
            min={0}
            max={1.5}
            step={0.01}
            value={channel.volume}
            onChange={(e) => onChange({ volume: parseFloat(e.target.value) })}
            onDoubleClick={() => onChange({ volume: 1.0 })}
            className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-emerald-400"
            style={{ accentColor: stem.color }}
          />
        </div>

        <div className="flex w-16 flex-col gap-1">
          <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500">
            <span>Pan</span>
            <span className="font-mono text-zinc-400">
              {Math.abs(channel.pan) < 0.05
                ? 'C'
                : channel.pan < 0
                ? `L${Math.round(-channel.pan * 100)}`
                : `R${Math.round(channel.pan * 100)}`}
            </span>
          </div>
          <input
            type="range"
            min={-1}
            max={1}
            step={0.05}
            value={channel.pan}
            onChange={(e) => onChange({ pan: parseFloat(e.target.value) })}
            onDoubleClick={() => onChange({ pan: 0 })}
            className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-zinc-400"
          />
        </div>

        {/* Independent Key control per mix channel */}
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500">
            <span>Key</span>
          </div>
          <div className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-1 py-0.5">
            <button
              type="button"
              disabled={pitch <= -6}
              onClick={() => onChange({ pitchSemitones: Math.max(-6, pitch - 1) })}
              className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-white disabled:opacity-30"
              title="Lower this mix 1 semitone"
            >
              <Minus size={11} />
            </button>
            <button
              type="button"
              onClick={() => onChange({ pitchSemitones: 0 })}
              title="Click to reset this stem key to 0 st"
              className={`w-8 text-center font-mono text-[11px] font-bold ${
                pitch !== 0 ? 'text-amber-300' : 'text-zinc-400'
              }`}
            >
              {pitch > 0 ? `+${pitch}` : pitch}st
            </button>
            <button
              type="button"
              disabled={pitch >= 6}
              onClick={() => onChange({ pitchSemitones: Math.min(6, pitch + 1) })}
              className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-white disabled:opacity-30"
              title="Raise this mix 1 semitone"
            >
              <Plus size={11} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
