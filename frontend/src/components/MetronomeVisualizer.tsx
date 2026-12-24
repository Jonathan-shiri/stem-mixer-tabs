import React, { useEffect, useState } from 'react';
import { Crosshair, Flame, Minus, Plus, Timer, Volume2, VolumeX } from 'lucide-react';
import type { MixerMode, RhythmType } from '../types';

interface MetronomeVisualizerProps {
  mode: MixerMode;
  isReady: boolean;
  isPlaying: boolean;
  currentTime: number;
  getAudibleTime: () => number;
  baseBpm: number;
  targetBpm: number;
  beatOffset: number;
  rhythm: RhythmType;
  metronomeEnabled: boolean;
  compasPattern: 'traditional' | 'bulerias';
  onToggleMetronome: () => void;
  onChangeCompasPattern: (pattern: 'traditional' | 'bulerias') => void;
  onSetBeatOffset: (offsetSec: number) => void;
  onCalibrateBaseBpm: (newBaseBpm: number) => void;
}

const METER_BEATS: Record<RhythmType, number> = {
  '4/4': 4,
  '3/4': 3,
  '6/8': 6,
  '12/8': 12,
};

export const MetronomeVisualizer: React.FC<MetronomeVisualizerProps> = ({
  mode,
  isReady,
  isPlaying,
  currentTime,
  getAudibleTime,
  baseBpm,
  targetBpm,
  beatOffset,
  rhythm,
  metronomeEnabled,
  compasPattern,
  onToggleMetronome,
  onChangeCompasPattern,
  onSetBeatOffset,
  onCalibrateBaseBpm,
}) => {
  const [force12Beat, setForce12Beat] = useState(true);
  const [liveTime, setLiveTime] = useState(currentTime);

  useEffect(() => {
    if (!isPlaying) {
      setLiveTime(currentTime);
      return;
    }
    let rafId = 0;
    const tick = () => {
      setLiveTime(getAudibleTime());
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, currentTime, getAudibleTime]);

  const safeBaseBpm = baseBpm > 10 ? baseBpm : 120;
  const beatDur = 60.0 / safeBaseBpm;
  const rel = liveTime - (beatOffset || 0);
  const isBeforeFirstBeat = rel < 0;
  const beatTotal = isBeforeFirstBeat ? 0 : rel / beatDur;
  const beatIdx = Math.floor(beatTotal);
  const beatFrac = isBeforeFirstBeat ? 0 : beatTotal - beatIdx;

  const isFlamencoClock = mode === 'flamenco';
  const clockBeats = isFlamencoClock
    ? force12Beat
      ? 12
      : METER_BEATS[rhythm] ?? 12
    : METER_BEATS[rhythm] ?? 4;

  const pos = isReady && !isBeforeFirstBeat ? beatIdx % clockBeats : 0;
  const measureNum =
    isReady && !isBeforeFirstBeat ? Math.floor(beatIdx / clockBeats) + 1 : 1;

  const displayBeat = clockBeats === 12 ? (pos === 0 ? 12 : pos) : pos + 1;

  const midAccentPos = compasPattern === 'bulerias' ? 7 : 6;
  const accentSet =
    clockBeats === 12
      ? new Set([0, 3, midAccentPos, 8, 10])
      : clockBeats === 6
      ? new Set([0, 3])
      : new Set([0]);

  const isAccentedBeat = accentSet.has(pos);
  const isStrongest = pos === 0;
  const pulse =
    isPlaying && !isBeforeFirstBeat ? Math.max(0, 1 - beatFrac * 2.4) : 0;

  const continuousPos =
    isPlaying && !isBeforeFirstBeat ? pos + beatFrac : pos;
  const handDeg = (continuousPos / clockBeats) * 360 - 90;
  const handRad = (handDeg * Math.PI) / 180;
  const cx = 110;
  const cy = 110;
  const radius = 82;
  const handLen = 64;
  const hx = cx + Math.cos(handRad) * handLen;
  const hy = cy + Math.sin(handRad) * handLen;

  return (
    <section className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-4 shadow-xl">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-2.5">
        <div className="flex items-center gap-2">
          <div
            className={`flex h-8 w-8 items-center justify-center rounded-lg ${
              isFlamencoClock
                ? 'bg-amber-500/15 text-amber-400'
                : 'bg-cyan-500/15 text-cyan-400'
            }`}
          >
            {isFlamencoClock ? <Flame size={16} /> : <Timer size={16} />}
          </div>
          <div>
            <h2 className="text-sm font-bold text-white">
              {isFlamencoClock ? 'Flamenco Compás Clock' : 'Live Beat Metronome'}
            </h2>
            <p className="text-[11px] text-zinc-400">
              {isFlamencoClock
                ? `${clockBeats}-beat compás · ${Math.round(targetBpm)} BPM (base ${safeBaseBpm.toFixed(1)})`
                : `${rhythm} meter · ${Math.round(targetBpm)} BPM (base ${safeBaseBpm.toFixed(1)})`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Beat-Sync & BPM Half/Double Calibration */}
          {isReady && (
            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-1.5 py-1 text-[10px]">
              <button
                type="button"
                onClick={() => onCalibrateBaseBpm(Math.max(40, safeBaseBpm * 0.5))}
                className="rounded px-1.5 py-0.5 font-mono font-bold text-zinc-300 hover:bg-zinc-800"
                title="Halve detected song BPM (if counting twice as fast)"
              >
                ½x
              </button>
              <button
                type="button"
                onClick={() => onCalibrateBaseBpm(Math.min(280, safeBaseBpm * 2.0))}
                className="rounded px-1.5 py-0.5 font-mono font-bold text-zinc-300 hover:bg-zinc-800"
                title="Double detected song BPM (if counting half as fast)"
              >
                2x
              </button>
              <span className="h-3 w-px bg-zinc-800" />
              <button
                type="button"
                onClick={() => onSetBeatOffset(Math.max(0, beatOffset - 0.025))}
                className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                title="Nudge beat grid 25ms earlier"
              >
                <Minus size={11} />
              </button>
              <button
                type="button"
                onClick={() => onSetBeatOffset(getAudibleTime())}
                className="flex items-center gap-1 rounded bg-zinc-800 px-2 py-0.5 font-semibold text-emerald-300 hover:bg-zinc-700"
                title={`Snap Beat ${clockBeats === 12 ? '12' : '1'} to current playback moment`}
              >
                <Crosshair size={11} />
                Sync {clockBeats === 12 ? '12' : '1'}
              </button>
              <button
                type="button"
                onClick={() => onSetBeatOffset(beatOffset + 0.025)}
                className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                title="Nudge beat grid 25ms later"
              >
                <Plus size={11} />
              </button>
            </div>
          )}

          {isFlamencoClock && (
            <>
              <div className="flex rounded-lg bg-zinc-950 p-0.5 text-[11px] ring-1 ring-zinc-800">
                <button
                  type="button"
                  onClick={() => setForce12Beat(true)}
                  className={`rounded-md px-2 py-1 font-semibold transition ${
                    force12Beat
                      ? 'bg-amber-500 text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  12-Beat Clock
                </button>
                <button
                  type="button"
                  onClick={() => setForce12Beat(false)}
                  className={`rounded-md px-2 py-1 font-semibold transition ${
                    !force12Beat
                      ? 'bg-amber-500 text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Meter ({rhythm})
                </button>
              </div>

              {clockBeats === 12 && (
                <select
                  value={compasPattern}
                  onChange={(e) =>
                    onChangeCompasPattern(
                      e.target.value as 'traditional' | 'bulerias'
                    )
                  }
                  className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1 text-[11px] text-amber-300 focus:border-amber-500 focus:outline-none"
                  title="Compás accent pattern"
                >
                  <option value="traditional">Accents: 12 · 3 · 6 · 8 · 10</option>
                  <option value="bulerias">Bulerías: 12 · 3 · 7 · 8 · 10</option>
                </select>
              )}
            </>
          )}

          <button
            type="button"
            disabled={!isReady}
            onClick={onToggleMetronome}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
              metronomeEnabled
                ? 'bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-500/40'
                : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'
            } disabled:opacity-40`}
          >
            {metronomeEnabled ? <Volume2 size={13} /> : <VolumeX size={13} />}
            {metronomeEnabled ? 'Click On' : 'Click Off'}
          </button>
        </div>
      </div>

      {isFlamencoClock ? (
        <div className="flex flex-col items-center gap-4 sm:flex-row sm:justify-around">
          <div className="relative flex items-center justify-center">
            <svg width={220} height={220} viewBox="0 0 220 220">
              <circle
                cx={cx}
                cy={cy}
                r={radius}
                fill="none"
                stroke="#27272a"
                strokeWidth={2}
              />
              <circle
                cx={cx}
                cy={cy}
                r={radius - 16}
                fill="none"
                stroke="#18181b"
                strokeWidth={1}
                strokeDasharray="3 4"
              />

              <line
                x1={cx}
                y1={cy}
                x2={hx}
                y2={hy}
                stroke={
                  isStrongest
                    ? '#fb7185'
                    : isAccentedBeat
                    ? '#f59e0b'
                    : '#52525b'
                }
                strokeWidth={isAccentedBeat ? 3 : 2}
                strokeLinecap="round"
              />
              <circle
                cx={cx}
                cy={cy}
                r={34}
                fill="#09090b"
                stroke="#27272a"
                strokeWidth={1.5}
              />

              {Array.from({ length: clockBeats }).map((_, idx) => {
                const angle = ((idx / clockBeats) * 360 - 90) * (Math.PI / 180);
                const x = cx + Math.cos(angle) * radius;
                const y = cy + Math.sin(angle) * radius;
                const label =
                  clockBeats === 12 ? (idx === 0 ? 12 : idx) : idx + 1;
                const isAccent = accentSet.has(idx);
                const isActive = isReady && idx === pos;
                const isPrimary = idx === 0;

                const baseR = isPrimary ? 16 : isAccent ? 14 : 11;
                const activeBoost = isActive ? 2.5 + pulse * 3 : 0;

                return (
                  <g key={idx}>
                    {isActive && pulse > 0.05 && (
                      <circle
                        cx={x}
                        cy={y}
                        r={baseR + (1 - pulse) * 14}
                        fill="none"
                        stroke={
                          isPrimary
                            ? '#f43f5e'
                            : isAccent
                            ? '#f59e0b'
                            : '#34d399'
                        }
                        strokeOpacity={pulse * 0.75}
                        strokeWidth={2}
                      />
                    )}
                    <circle
                      cx={x}
                      cy={y}
                      r={baseR + activeBoost}
                      fill={
                        isActive
                          ? isPrimary
                            ? '#f43f5e'
                            : isAccent
                            ? '#f59e0b'
                            : '#10b981'
                          : isPrimary
                          ? '#3f1520'
                          : isAccent
                          ? '#2e2108'
                          : '#18181b'
                      }
                      stroke={
                        isActive
                          ? '#ffffff'
                          : isPrimary
                          ? '#fb7185'
                          : isAccent
                          ? '#d97706'
                          : '#3f3f46'
                      }
                      strokeWidth={isActive ? 2 : 1.2}
                    />
                    <text
                      x={x}
                      y={y + 4}
                      textAnchor="middle"
                      className={`font-mono text-[11px] font-extrabold select-none ${
                        isActive
                          ? 'fill-zinc-950'
                          : isPrimary
                          ? 'fill-rose-300'
                          : isAccent
                          ? 'fill-amber-300'
                          : 'fill-zinc-400'
                      }`}
                    >
                      {label}
                    </text>
                  </g>
                );
              })}

              <text
                x={cx}
                y={cy + 6}
                textAnchor="middle"
                className={`font-mono text-2xl font-black select-none ${
                  isStrongest
                    ? 'fill-rose-400'
                    : isAccentedBeat
                    ? 'fill-amber-300'
                    : 'fill-zinc-100'
                }`}
              >
                {isReady ? displayBeat : '12'}
              </text>
              <text
                x={cx}
                y={cy + 20}
                textAnchor="middle"
                className="fill-zinc-500 font-mono text-[9px] uppercase tracking-wider select-none"
              >
                {isReady ? `Bar ${measureNum}` : 'Ready'}
              </text>
            </svg>
          </div>

          <div className="flex flex-col gap-2.5 text-xs max-w-xs">
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/75 p-3">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>Current Beat</span>
                <span className="font-mono text-zinc-300">
                  Compás #{measureNum}
                </span>
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span
                  className={`font-mono text-2xl font-black ${
                    isStrongest
                      ? 'text-rose-400'
                      : isAccentedBeat
                      ? 'text-amber-300'
                      : 'text-white'
                  }`}
                >
                  Beat {isReady ? displayBeat : '—'}
                </span>
                {isReady && isAccentedBeat && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                      isStrongest
                        ? 'bg-rose-500/20 text-rose-300'
                        : 'bg-amber-500/20 text-amber-300'
                    }`}
                  >
                    {isStrongest ? 'Remate / Strong' : 'Accent'}
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-1.5 text-[11px] text-zinc-400">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-500" />
                <span>Beat {clockBeats === 12 ? '12' : '1'}: Strong Compás Anchor</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />
                <span>
                  Amber Nodes:{' '}
                  {clockBeats === 12
                    ? compasPattern === 'bulerias'
                      ? '3, 7, 8, 10 (Bulerías)'
                      : '3, 6, 8, 10 (Soleá / Bulerías)'
                    : clockBeats === 6
                    ? '1, 4 (Compound Accent)'
                    : 'Downbeat'}
                </span>
              </div>
              <div className="text-[10px] text-zinc-500">
                Tip: If a song starts with free-tempo singing, press{' '}
                <strong className="text-emerald-300">Sync 12</strong> on a downbeat or tap{' '}
                <strong className="text-zinc-300">½x / 2x</strong>.
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {Array.from({ length: clockBeats }).map((_, idx) => {
                const isActive = isReady && idx === pos;
                const isDownbeat = idx === 0;
                const isSubAccent = clockBeats === 6 && idx === 3;
                return (
                  <div
                    key={idx}
                    style={{
                      transform:
                        isActive && pulse > 0
                          ? `scale(${1 + pulse * 0.14})`
                          : 'scale(1)',
                    }}
                    className={`flex h-11 min-w-[44px] flex-col items-center justify-center rounded-xl border font-mono transition-colors ${
                      isActive
                        ? isDownbeat
                          ? 'border-emerald-300 bg-emerald-500 text-zinc-950 shadow-lg shadow-emerald-500/35'
                          : isSubAccent
                          ? 'border-amber-300 bg-amber-400 text-zinc-950 shadow-md shadow-amber-500/30'
                          : 'border-cyan-300 bg-cyan-400 text-zinc-950 shadow-md shadow-cyan-500/30'
                        : isDownbeat
                        ? 'border-emerald-500/30 bg-zinc-950 text-emerald-400'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-500'
                    }`}
                  >
                    <span className="text-sm font-black">{idx + 1}</span>
                  </div>
                );
              })}
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2 text-right font-mono">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                Bar {isReady ? measureNum : '—'}
              </div>
              <div className="text-sm font-bold text-white">
                Beat {isReady ? displayBeat : '—'} / {clockBeats}
              </div>
            </div>
          </div>

          <div className="relative h-2 w-full overflow-hidden rounded-full bg-zinc-950 ring-1 ring-zinc-800">
            <div
              className="h-full rounded-full bg-gradient-to-r from-emerald-500 via-cyan-400 to-emerald-400"
              style={{
                width: `${
                  isReady
                    ? Math.min(100, ((pos + beatFrac) / clockBeats) * 100)
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      )}
    </section>
  );
};
