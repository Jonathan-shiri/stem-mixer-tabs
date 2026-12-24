import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileAudio,
  Flame,
  Guitar,
  Loader2,
  Music,
  Sparkles,
} from 'lucide-react';
import type { GuitarTabResponse, MixerMode, TabMeasure } from '../types';
import { resolveApiUrl } from '../api';
import { ChordBadgeWithTooltip } from './ChordPopover';

interface GuitarTabPanelProps {
  jobId: string | null;
  mode: MixerMode;
  isTrackReady: boolean;
  currentTime: number;
  tabData: GuitarTabResponse | null;
  isGenerating: boolean;
  error: string | null;
  onGenerate: (options: {
    tuning: 'standard' | 'drop_d';
    sensitivity: number;
    quantize_subdivision: 8 | 16;
  }) => void;
  onSeek: (timeSec: number) => void;
}

const STRING_NAMES: Record<'standard' | 'drop_d', string[]> = {
  standard: ['e', 'B', 'G', 'D', 'A', 'E'],
  drop_d: ['e', 'B', 'G', 'D', 'A', 'D'],
};

const MeasureCard: React.FC<{
  measure: TabMeasure;
  stringLabels: string[];
  tuning: 'standard' | 'drop_d';
  isActive: boolean;
  activeTime: number;
  beatsPerMeasure: number;
  onSeek: (t: number) => void;
  innerRef?: React.Ref<HTMLButtonElement>;
}> = React.memo(({
  measure,
  stringLabels,
  tuning,
  isActive,
  activeTime,
  beatsPerMeasure,
  onSeek,
  innerRef,
}) => {
  return (
    <button
      ref={innerRef}
      type="button"
      onClick={() => onSeek(measure.start_time)}
      className={`group flex flex-col rounded-xl border p-2.5 text-left transition ${
        isActive
          ? 'border-amber-500/80 bg-amber-500/10 shadow-lg shadow-amber-500/10'
          : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-700 hover:bg-zinc-900/70'
      }`}
      title={`Jump to Measure ${measure.index} (${measure.start_time.toFixed(1)}s)`}
    >
      <div className="mb-1.5 flex items-center justify-between gap-1 text-[10px] font-mono">
        <div className="flex items-center gap-1.5">
          <span className={isActive ? 'font-bold text-amber-400' : 'text-zinc-500'}>
            M{measure.index}
          </span>
          {measure.chord && (
            <ChordBadgeWithTooltip
              chord={measure.chord}
              tuning={tuning}
              variant="measure"
            />
          )}
        </div>
        <span className="text-zinc-600">{measure.start_time.toFixed(1)}s</span>
      </div>

      <div className="relative flex flex-col gap-[3px] font-mono text-[11px]">
        {[1, 2, 3, 4, 5, 6].map((stringNum, rowIdx) => {
          const notesOnString = measure.notes.filter((n) => n.string === stringNum);
          return (
            <div key={stringNum} className="relative flex h-4 items-center">
              <span className="w-4 shrink-0 text-[10px] font-bold text-zinc-500">
                {stringLabels[rowIdx]}
              </span>
              <div className="relative flex flex-1 items-center">
                <div
                  className={`h-px w-full ${
                    isActive ? 'bg-zinc-600' : 'bg-zinc-800'
                  }`}
                />
                {notesOnString.map((note, idx) => {
                  const leftPct = Math.max(
                    4,
                    Math.min(95, ((note.beat - 1.0) / Math.max(1, beatsPerMeasure)) * 100 + 3)
                  );
                  const isNoteActive =
                    isActive &&
                    activeTime >= note.time - 0.06 &&
                    activeTime <= note.time + Math.max(0.22, note.duration);
                  return (
                    <span
                      key={`${note.beat}-${note.fret}-${idx}`}
                      style={{ left: `${leftPct}%` }}
                      title={`${note.note_name} (String ${note.string}, Fret ${note.fret})`}
                      className={`absolute -translate-x-1/2 rounded px-1 leading-tight font-bold transition ${
                        isNoteActive
                          ? 'bg-amber-400 text-zinc-950 scale-110 shadow-sm shadow-amber-400/50'
                          : 'bg-zinc-900 text-amber-300 ring-1 ring-zinc-700'
                      }`}
                    >
                      {note.fret}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </button>
  );
});

export const GuitarTabPanel: React.FC<GuitarTabPanelProps> = React.memo(({
  jobId,
  mode,
  isTrackReady,
  currentTime,
  tabData,
  isGenerating,
  error,
  onGenerate,
  onSeek,
}) => {
  const [tuning, setTuning] = useState<'standard' | 'drop_d'>('standard');
  const [sensitivity, setSensitivity] = useState<number>(0.45);
  const [subdivision, setSubdivision] = useState<8 | 16>(16);
  const [viewMode, setViewMode] = useState<'interactive' | 'ascii'>('interactive');
  const [autoScroll, setAutoScroll] = useState<boolean>(true);
  const [copied, setCopied] = useState<boolean>(false);

  const activeMeasureRef = useRef<HTMLButtonElement | null>(null);
  const lastActiveMeasureRef = useRef<number>(-1);

  const activeMeasureIndex = tabData
    ? tabData.measures.find(
        (m) => currentTime >= m.start_time && currentTime < m.end_time
      )?.index ?? -1
    : -1;

  useEffect(() => {
    if (
      autoScroll &&
      viewMode === 'interactive' &&
      activeMeasureIndex !== -1 &&
      activeMeasureIndex !== lastActiveMeasureRef.current
    ) {
      lastActiveMeasureRef.current = activeMeasureIndex;
      activeMeasureRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }
  }, [activeMeasureIndex, autoScroll, viewMode]);

  const handleCopyAscii = async () => {
    if (!tabData) return;
    await navigator.clipboard.writeText(tabData.ascii_tab);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const stringLabels = STRING_NAMES[(tabData?.tuning as 'standard' | 'drop_d') ?? tuning] ?? STRING_NAMES.standard;

  return (
    <section className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-4 shadow-xl">
      {/* Header & Controls */}
      <div className="flex flex-col gap-3 border-b border-zinc-800 pb-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
            <Guitar size={18} />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white">
              {mode === 'flamenco'
                ? 'Flamenco Guitar Tabs, Chords & Cadence'
                : 'AI Guitar Tabs & Chords'}
            </h2>
            <p className="text-xs text-zinc-400">
              {mode === 'flamenco'
                ? 'Transcribes guitarra into tabs, measure chords, Phrygian scale & Andalusian cadence'
                : 'Transcribes the isolated guitar stem into playable 6-string tablature & chords'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={tuning}
            onChange={(e) => setTuning(e.target.value as 'standard' | 'drop_d')}
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-amber-500 focus:outline-none"
          >
            <option value="standard">Standard (E A D G B e)</option>
            <option value="drop_d">Drop D (D A D G B e)</option>
          </select>

          <select
            value={subdivision}
            onChange={(e) => setSubdivision(Number(e.target.value) as 8 | 16)}
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-amber-500 focus:outline-none"
            title="Quantization grid"
          >
            <option value={16}>16th Grid</option>
            <option value={8}>8th Grid</option>
          </select>

          <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1">
            <span className="text-[11px] text-zinc-400">Detail</span>
            <input
              type="range"
              min={0.2}
              max={0.8}
              step={0.05}
              value={sensitivity}
              onChange={(e) => setSensitivity(parseFloat(e.target.value))}
              className="h-1.5 w-20 cursor-pointer accent-amber-400"
            />
            <span className="w-7 text-right font-mono text-[11px] text-amber-300">
              {Math.round(sensitivity * 100)}%
            </span>
          </div>

          <button
            type="button"
            disabled={!isTrackReady || isGenerating}
            onClick={() =>
              onGenerate({
                tuning,
                sensitivity,
                quantize_subdivision: subdivision,
              })
            }
            className="flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-bold text-zinc-950 shadow-sm shadow-amber-500/25 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            {isGenerating ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                Transcribing...
              </>
            ) : (
              <>
                <Sparkles size={14} />
                {tabData ? 'Regenerate Tabs' : 'Generate Guitar Tabs'}
              </>
            )}
          </button>
        </div>
      </div>

      {error && (
        <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {!tabData && !isGenerating && (
        <div className="flex flex-col items-center justify-center py-10 text-center text-zinc-500">
          <Guitar size={28} className="mb-2 opacity-40" />
          <p className="text-sm font-medium text-zinc-300">
            {isTrackReady
              ? 'Click "Generate Guitar Tabs" to transcribe chords, scale & tabs'
              : 'Process a track first to enable AI guitar tab transcription'}
          </p>
          <p className="mt-1 max-w-md text-xs text-zinc-500">
            Detects chords per measure, identifies Phrygian scales & Andalusian cadences in Flamenco mode, and optimizes 6-string fingerings.
          </p>
        </div>
      )}

      {isGenerating && (
        <div className="flex flex-col items-center justify-center py-10 text-center">
          <Loader2 size={28} className="mb-2.5 animate-spin text-amber-400" />
          <p className="text-sm font-medium text-zinc-200">
            Transcribing guitar notes, chords & flamenco harmony...
          </p>
        </div>
      )}

      {tabData && !isGenerating && (
        <div className="mt-3.5 space-y-3">
          {/* Harmony / Scale / Flamenco Cadence Summary Bar */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800/80 bg-zinc-950/70 px-3 py-2.5 text-xs">
            {tabData.detected_scale && (
              <span className="flex items-center gap-1.5 rounded-lg bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                <Music size={12} />
                Scale: {tabData.detected_scale}
              </span>
            )}

            {tabData.cadence && (
              <span className="flex items-center gap-1.5 rounded-lg bg-rose-500/15 px-2.5 py-1 font-semibold text-rose-200 ring-1 ring-rose-500/30">
                <Flame size={12} className="text-rose-400" />
                {tabData.cadence}
              </span>
            )}

            {tabData.chords_used.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 ml-auto">
                <span className="text-[11px] text-zinc-500 mr-1">
                  Chords (hover for frets):
                </span>
                {tabData.chords_used.map((chord) => (
                  <ChordBadgeWithTooltip
                    key={chord}
                    chord={chord}
                    tuning={(tabData.tuning as 'standard' | 'drop_d') ?? tuning}
                    variant="pill"
                  />
                ))}
              </div>
            )}
          </div>

          {/* Sub-toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <div className="flex rounded-lg bg-zinc-950 p-0.5 ring-1 ring-zinc-800">
                <button
                  type="button"
                  onClick={() => setViewMode('interactive')}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    viewMode === 'interactive'
                      ? 'bg-zinc-800 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Interactive Measures
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('ascii')}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    viewMode === 'ascii'
                      ? 'bg-zinc-800 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  ASCII Tab
                </button>
              </div>

              <span className="font-mono text-zinc-400">
                {tabData.note_count} notes · {tabData.measures.length} bars ·{' '}
                {tabData.time_signature} · {tabData.bpm.toFixed(0)} BPM
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {viewMode === 'interactive' && (
                <label className="flex cursor-pointer items-center gap-1.5 text-zinc-400 hover:text-zinc-200">
                  <input
                    type="checkbox"
                    checked={autoScroll}
                    onChange={(e) => setAutoScroll(e.target.checked)}
                    className="rounded border-zinc-700 bg-zinc-900 accent-amber-400"
                  />
                  Auto-follow
                </label>
              )}

              <button
                type="button"
                onClick={handleCopyAscii}
                className="flex items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1 text-zinc-300 hover:bg-zinc-700"
              >
                {copied ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                {copied ? 'Copied' : 'Copy ASCII'}
              </button>

              {jobId && !jobId.startsWith('offline-') && (
                <>
                  <a
                    href={resolveApiUrl(`/api/jobs/${jobId}/tabs/${tabData.tuning}/ascii`)}
                    download
                    className="flex items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1 text-zinc-300 hover:bg-zinc-700"
                  >
                    <Download size={13} />
                    .TXT
                  </a>
                  <a
                    href={resolveApiUrl(`/api/jobs/${jobId}/tabs/${tabData.tuning}/midi`)}
                    download
                    className="flex items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1 text-zinc-300 hover:bg-zinc-700"
                  >
                    <FileAudio size={13} />
                    .MID
                  </a>
                </>
              )}
            </div>
          </div>

          {viewMode === 'interactive' ? (
            <div
              className={`grid max-h-[400px] grid-cols-1 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2 ${
                tabData.beats_per_measure >= 12 ? 'lg:grid-cols-2' : 'lg:grid-cols-4'
              }`}
            >
              {tabData.measures.map((measure) => {
                const isActive = measure.index === activeMeasureIndex;
                return (
                  <MeasureCard
                    key={measure.index}
                    measure={measure}
                    stringLabels={stringLabels}
                    tuning={(tabData.tuning as 'standard' | 'drop_d') ?? tuning}
                    isActive={isActive}
                    activeTime={isActive ? currentTime : -1}
                    beatsPerMeasure={tabData.beats_per_measure || 4}
                    onSeek={onSeek}
                    innerRef={isActive ? activeMeasureRef : undefined}
                  />
                );
              })}
            </div>
          ) : (
            <pre className="max-h-[400px] overflow-auto rounded-xl border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-amber-200/90">
              {tabData.ascii_tab}
            </pre>
          )}
        </div>
      )}
    </section>
  );
});
