import React, { useMemo, useState } from 'react';
import {
  AudioWaveform,
  FileAudio,
  Loader2,
  Mic2,
  Music,
  Sparkles,
} from 'lucide-react';
import { resolveApiUrl } from '../api';
import type { MixerMode, VocalAnalysisResponse } from '../types';

interface VocalAnalysisPanelProps {
  jobId: string | null;
  mode: MixerMode;
  isTrackReady: boolean;
  currentTime: number;
  duration: number;
  vocalData: VocalAnalysisResponse | null;
  isAnalyzing: boolean;
  error: string | null;
  onAnalyze: (sensitivity: number) => void;
  onSeek: (timeSec: number) => void;
}

function formatSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

export const VocalAnalysisPanel: React.FC<VocalAnalysisPanelProps> = React.memo(({
  jobId,
  mode,
  isTrackReady,
  currentTime,
  duration,
  vocalData,
  isAnalyzing,
  error,
  onAnalyze,
  onSeek,
}) => {
  const [sensitivity, setSensitivity] = useState<number>(0.5);

  const activeNoteIdx = useMemo(() => {
    if (!vocalData) return -1;
    return vocalData.notes.findIndex(
      (n) => currentTime >= n.time - 0.04 && currentTime <= n.end_time + 0.04
    );
  }, [vocalData, currentTime]);

  const activeNote =
    vocalData && activeNoteIdx >= 0 ? vocalData.notes[activeNoteIdx] : null;

  const activeContour = useMemo(() => {
    if (!vocalData || vocalData.contour.length === 0) return null;
    let best = vocalData.contour[0];
    let bestDist = Math.abs(best.time - currentTime);
    for (const pt of vocalData.contour) {
      const d = Math.abs(pt.time - currentTime);
      if (d < bestDist) {
        best = pt;
        bestDist = d;
      }
      if (pt.time > currentTime + 0.15) break;
    }
    return bestDist <= 0.18 && best.note_name ? best : null;
  }, [vocalData, currentTime]);

  const liveNoteName = activeNote?.note_name ?? activeContour?.note_name ?? '—';
  const liveHz = activeNote?.avg_hz ?? activeContour?.hz ?? null;
  const liveCents = activeNote?.cents_offset ?? activeContour?.cents ?? 0;

  const totalDur = useMemo(() => {
    if (duration > 0) return duration;
    if (!vocalData) return 1;
    const lastNote = vocalData.notes[vocalData.notes.length - 1]?.end_time ?? 0;
    const lastCont = vocalData.contour[vocalData.contour.length - 1]?.time ?? 0;
    return Math.max(1, lastNote, lastCont);
  }, [duration, vocalData]);

  const { minMidi, maxMidi } = useMemo(() => {
    if (!vocalData || vocalData.notes.length === 0) {
      return { minMidi: 48, maxMidi: 72 };
    }
    let lo = 127;
    let hi = 0;
    for (const n of vocalData.notes) {
      if (n.midi < lo) lo = n.midi;
      if (n.midi > hi) hi = n.midi;
    }
    return {
      minMidi: Math.max(36, lo - 2),
      maxMidi: Math.min(88, Math.max(lo + 8, hi + 2)),
    };
  }, [vocalData]);

  // Build SVG polyline segments for continuous pitch contour
  const contourPaths = useMemo(() => {
    if (!vocalData || vocalData.contour.length === 0) return [];
    const paths: string[] = [];
    let currentPts: string[] = [];
    const midiSpan = Math.max(1, maxMidi - minMidi);

    for (const pt of vocalData.contour) {
      if (pt.midi == null) {
        if (currentPts.length > 1) paths.push(currentPts.join(' '));
        currentPts = [];
        continue;
      }
      const x = (pt.time / totalDur) * 1000;
      const clampedMidi = Math.max(minMidi, Math.min(maxMidi, pt.midi));
      const y = 110 - ((clampedMidi - minMidi) / midiSpan) * 96;
      currentPts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    if (currentPts.length > 1) paths.push(currentPts.join(' '));
    return paths;
  }, [vocalData, totalDur, minMidi, maxMidi]);

  const staticSvgLayers = useMemo(() => {
    if (!vocalData) return null;
    const midiSpan = Math.max(1, maxMidi - minMidi);
    return (
      <>
        {vocalData.notes.map((n, idx) => {
          const x = (n.time / totalDur) * 1000;
          const w = Math.max(2, ((n.end_time - n.time) / totalDur) * 1000);
          const y = 110 - ((n.midi - minMidi) / midiSpan) * 96;
          return (
            <rect
              key={`${n.time}-${idx}`}
              x={x}
              y={y - 4}
              width={w}
              height={8}
              rx={3}
              fill="#ec4899"
              fillOpacity={0.42}
            />
          );
        })}
        {contourPaths.map((pts, idx) => (
          <polyline
            key={idx}
            fill="none"
            stroke="#f472b6"
            strokeWidth={1.6}
            points={pts}
          />
        ))}
      </>
    );
  }, [vocalData, totalDur, minMidi, maxMidi, contourPaths]);

  const noteChips = useMemo(() => {
    if (!vocalData) return null;
    return vocalData.notes.map((note, idx) => {
      const isCurrent = idx === activeNoteIdx;
      return (
        <button
          key={`${note.time}-${idx}`}
          type="button"
          onClick={() => onSeek(note.time)}
          title={`Jump to ${formatSec(note.time)} · ${note.avg_hz} Hz (${
            note.cents_offset >= 0 ? `+${note.cents_offset}` : note.cents_offset
          }¢)`}
          className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs transition ${
            isCurrent
              ? 'border-pink-400 bg-pink-500/20 text-white shadow-sm shadow-pink-500/20'
              : 'border-zinc-800 bg-zinc-950/70 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900'
          }`}
        >
          <span className="font-mono text-[10px] text-zinc-500">
            M{note.measure} {formatSec(note.time)}
          </span>
          <span className="font-mono font-bold text-pink-300">
            {note.note_name}
          </span>
        </button>
      );
    });
  }, [vocalData, activeNoteIdx, onSeek]);

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * totalDur);
  };

  return (
    <section className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-4 shadow-xl">
      {/* Header & Controls */}
      <div className="flex flex-col gap-3 border-b border-zinc-800 pb-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-pink-500/15 text-pink-400">
            <Mic2 size={18} />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white">
              {mode === 'flamenco'
                ? 'Cante (Singing) Note & Melisma Analyzer'
                : 'Vocal Pitch & Note Estimator'}
            </h2>
            <p className="text-xs text-zinc-400">
              {mode === 'flamenco'
                ? 'Estimates sung cante notes, microtonal inflection, range & Phrygian scale'
                : 'Analyzes the singing stem to estimate sung notes, pitch contour, range & scale'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1">
            <span className="text-[11px] text-zinc-400">Detail</span>
            <input
              type="range"
              min={0.2}
              max={0.85}
              step={0.05}
              value={sensitivity}
              onChange={(e) => setSensitivity(parseFloat(e.target.value))}
              className="h-1.5 w-20 cursor-pointer accent-pink-400"
            />
            <span className="w-7 text-right font-mono text-[11px] text-pink-300">
              {Math.round(sensitivity * 100)}%
            </span>
          </div>

          <button
            type="button"
            disabled={!isTrackReady || isAnalyzing}
            onClick={() => onAnalyze(sensitivity)}
            className="flex items-center gap-1.5 rounded-lg bg-pink-500 px-3.5 py-1.5 text-xs font-bold text-white shadow-sm shadow-pink-500/25 transition hover:bg-pink-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            {isAnalyzing ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                Analyzing Singing...
              </>
            ) : (
              <>
                <Sparkles size={14} />
                {vocalData ? 'Re-analyze Singing' : 'Analyze Singing'}
              </>
            )}
          </button>

          {vocalData && vocalData.note_count > 0 && jobId && !jobId.startsWith('offline-') && (
            <a
              href={resolveApiUrl(`/api/jobs/${jobId}/vocals/midi`)}
              download
              className="flex items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-700"
              title="Download sung melody as MIDI"
            >
              <FileAudio size={13} />
              .MID
            </a>
          )}
        </div>
      </div>

      {error && (
        <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {!vocalData && !isAnalyzing && (
        <div className="flex flex-col items-center justify-center py-8 text-center text-zinc-500">
          <AudioWaveform size={26} className="mb-2 opacity-40" />
          <p className="text-sm font-medium text-zinc-300">
            {isTrackReady
              ? 'Click "Analyze Singing" to estimate the vocal notes & melody contour'
              : 'Process a track first to analyze the singing stem'}
          </p>
          <p className="mt-1 max-w-md text-xs text-zinc-500">
            Works in both Classic (Generic) and Flamenco modes — tracks live sung notes, cents inflection, vocal range, and melody MIDI.
          </p>
        </div>
      )}

      {isAnalyzing && (
        <div className="flex flex-col items-center justify-center py-8 text-center">
          <Loader2 size={26} className="mb-2 animate-spin text-pink-400" />
          <p className="text-sm font-medium text-zinc-200">
            Tracking fundamental vocal pitch & estimating sung notes...
          </p>
        </div>
      )}

      {vocalData && !isAnalyzing && (
        <div className="mt-3.5 space-y-3">
          {/* Live Note Readout + Summary Badges */}
          <div className="flex flex-col gap-3 rounded-xl border border-zinc-800/80 bg-zinc-950/75 p-3 lg:flex-row lg:items-center lg:justify-between">
            {/* Live Singing Monitor */}
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 min-w-[64px] items-center justify-center rounded-xl border border-pink-500/30 bg-pink-500/15 px-3 font-mono text-xl font-extrabold text-pink-300">
                {liveNoteName}
              </div>
              <div className="space-y-0.5 text-xs">
                <div className="font-semibold text-zinc-200">
                  Now Singing
                  {activeNote && activeNote.vibrato_cents >= 18 && (
                    <span className="ml-2 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                      ±{activeNote.vibrato_cents}¢ vibrato
                    </span>
                  )}
                </div>
                <div className="font-mono text-[11px] text-zinc-400">
                  {liveHz ? `${liveHz.toFixed(1)} Hz` : 'Instrumental / Pause'}
                  {liveHz && (
                    <span
                      className={`ml-2 ${
                        Math.abs(liveCents) <= 15
                          ? 'text-emerald-400'
                          : 'text-amber-300'
                      }`}
                    >
                      ({liveCents >= 0 ? `+${liveCents}` : liveCents}¢)
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Scale, Range, Dominant Notes */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {vocalData.detected_scale && (
                <span className="flex items-center gap-1.5 rounded-lg bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                  <Music size={12} />
                  {vocalData.detected_scale}
                </span>
              )}

              {vocalData.lowest_note && vocalData.highest_note && (
                <span className="rounded-lg bg-zinc-800 px-2.5 py-1 font-mono text-zinc-200">
                  Range: {vocalData.lowest_note} – {vocalData.highest_note}
                </span>
              )}

              {vocalData.dominant_notes.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[11px] text-zinc-500 mr-0.5">
                    Top Notes:
                  </span>
                  {vocalData.dominant_notes.map((n) => (
                    <span
                      key={n}
                      className="rounded-md bg-pink-500/15 px-1.5 py-0.5 font-mono text-[11px] font-bold text-pink-300 ring-1 ring-pink-500/25"
                    >
                      {n}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Interactive Pitch Contour & Note Roll */}
          {vocalData.note_count > 0 ? (
            <>
              <div className="rounded-xl border border-zinc-800 bg-zinc-950/90 p-2.5">
                <div className="mb-1 flex items-center justify-between text-[10px] text-zinc-500">
                  <span>
                    Melody Pitch Contour ({vocalData.note_count} sung notes · click timeline to seek)
                  </span>
                  <span className="font-mono">
                    {vocalData.lowest_note} → {vocalData.highest_note}
                  </span>
                </div>
                <svg
                  viewBox="0 0 1000 120"
                  preserveAspectRatio="none"
                  onClick={handleSvgClick}
                  className="h-28 w-full cursor-pointer"
                >
                  {/* Subtle horizontal pitch lanes */}
                  {[25, 50, 75, 100].map((y) => (
                    <line
                      key={y}
                      x1={0}
                      y1={y}
                      x2={1000}
                      y2={y}
                      stroke="#27272a"
                      strokeDasharray="3 4"
                      strokeWidth={0.8}
                    />
                  ))}

                  {staticSvgLayers}

                  {activeNote && (
                    <rect
                      x={(activeNote.time / totalDur) * 1000}
                      y={
                        110 -
                        ((activeNote.midi - minMidi) / Math.max(1, maxMidi - minMidi)) *
                          96 -
                        5
                      }
                      width={Math.max(
                        3,
                        ((activeNote.end_time - activeNote.time) / totalDur) * 1000
                      )}
                      height={10}
                      rx={3}
                      fill="#fbbf24"
                      fillOpacity={0.95}
                    />
                  )}

                  {/* Playhead */}
                  <line
                    x1={(currentTime / totalDur) * 1000}
                    y1={0}
                    x2={(currentTime / totalDur) * 1000}
                    y2={120}
                    stroke="#ffffff"
                    strokeWidth={2}
                  />
                </svg>
              </div>

              {/* Clickable Sung Notes Timeline */}
              <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto pr-1">
                {noteChips}
              </div>
            </>
          ) : (
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4 text-center text-xs text-zinc-400">
              No clear singing notes were detected in this stem (try increasing Detail %).
            </div>
          )}
        </div>
      )}
    </section>
  );
});
