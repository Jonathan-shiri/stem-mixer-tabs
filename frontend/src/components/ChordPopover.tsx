import React, { useEffect, useRef, useState } from 'react';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_MAP: Record<string, number> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
};

const SUFFIX_INTERVALS: Record<string, number[]> = {
  '': [0, 4, 7],
  m: [0, 3, 7],
  '7': [0, 4, 7, 10],
  m7: [0, 3, 7, 10],
  maj7: [0, 4, 7, 11],
  sus4: [0, 5, 7],
  dim: [0, 3, 6],
  '7b9': [0, 4, 7, 10, 1],
};

// Standard tuning MIDI from string 6 (low E) to string 1 (high e)
const TUNING_OPEN_MIDI: Record<'standard' | 'drop_d', number[]> = {
  standard: [40, 45, 50, 55, 59, 64],
  drop_d: [38, 45, 50, 55, 59, 64],
};

const TUNING_LABELS: Record<'standard' | 'drop_d', string[]> = {
  standard: ['E', 'A', 'D', 'G', 'B', 'e'],
  drop_d: ['D', 'A', 'D', 'G', 'B', 'e'],
};

// Canonical open & flamenco guitar chord shapes [str6, str5, str4, str3, str2, str1] (null = muted)
const STANDARD_SHAPES: Record<string, (number | null)[]> = {
  C: [null, 3, 2, 0, 1, 0],
  Cm: [null, 3, 5, 5, 4, 3],
  C7: [null, 3, 2, 3, 1, 0],
  Cmaj7: [null, 3, 2, 0, 0, 0],
  D: [null, null, 0, 2, 3, 2],
  Dm: [null, null, 0, 2, 3, 1],
  D7: [null, null, 0, 2, 1, 2],
  Dm7: [null, null, 0, 2, 1, 1],
  Dmaj7: [null, null, 0, 2, 2, 2],
  Dsus4: [null, null, 0, 2, 3, 3],
  E: [0, 2, 2, 1, 0, 0],
  Em: [0, 2, 2, 0, 0, 0],
  E7: [0, 2, 0, 1, 0, 0],
  Em7: [0, 2, 0, 0, 0, 0],
  E7b9: [0, 2, 0, 1, 0, 1],
  Esus4: [0, 2, 2, 2, 0, 0],
  F: [1, 3, 3, 2, 1, 1],
  Fm: [1, 3, 3, 1, 1, 1],
  F7: [1, 3, 1, 2, 1, 1],
  Fmaj7: [null, null, 3, 2, 1, 0],
  'F#': [2, 4, 4, 3, 2, 2],
  'F#m': [2, 4, 4, 2, 2, 2],
  'F#7': [2, 4, 2, 3, 2, 2],
  G: [3, 2, 0, 0, 0, 3],
  Gm: [3, 5, 5, 3, 3, 3],
  G7: [3, 2, 0, 0, 0, 1],
  A: [null, 0, 2, 2, 2, 0],
  Am: [null, 0, 2, 2, 1, 0],
  A7: [null, 0, 2, 0, 2, 0],
  Am7: [null, 0, 2, 0, 1, 0],
  A7b9: [null, 0, 2, 3, 2, 3],
  Asus4: [null, 0, 2, 2, 3, 0],
  Bb: [null, 1, 3, 3, 3, 1],
  Bbm: [null, 1, 3, 3, 2, 1],
  B7: [null, 2, 1, 2, 0, 2],
  Bm: [null, 2, 4, 4, 3, 2],
  B: [null, 2, 4, 4, 4, 2],
};

function parseChord(chordName: string): { rootPc: number; suffix: string } | null {
  const m = chordName.trim().match(/^([A-G](?:#|b)?)(.*)$/);
  if (!m) return null;
  const rootPc = FLAT_MAP[m[1]];
  if (rootPc === undefined) return null;
  const suffix = m[2] in SUFFIX_INTERVALS ? m[2] : '';
  return { rootPc, suffix };
}

function solveVoicing(
  rootPc: number,
  suffix: string,
  tuning: 'standard' | 'drop_d'
): (number | null)[] {
  const openMidis = TUNING_OPEN_MIDI[tuning];
  const intervals = SUFFIX_INTERVALS[suffix] ?? SUFFIX_INTERVALS[''];
  const chordPcs = new Set(intervals.map((i) => (rootPc + i) % 12));

  // Find lowest bass string (6, 5, or 4) that hits root within frets 0..7
  let bassStr = 0;
  let bassFret = 0;
  let foundBass = false;
  for (let s = 0; s <= 2; s++) {
    const f = (rootPc - (openMidis[s] % 12) + 12) % 12;
    if (f <= 7) {
      bassStr = s;
      bassFret = f;
      foundBass = true;
      break;
    }
  }
  if (!foundBass) {
    bassStr = 0;
    bassFret = (rootPc - (openMidis[0] % 12) + 12) % 12;
  }

  const minWindow = Math.max(1, bassFret === 0 ? 1 : bassFret);
  const maxWindow = minWindow + 3;

  const frets: (number | null)[] = [null, null, null, null, null, null];
  frets[bassStr] = bassFret;

  for (let s = bassStr + 1; s < 6; s++) {
    let bestFret: number | null = null;
    for (let f = 0; f <= 12; f++) {
      if (f !== 0 && (f < minWindow || f > maxWindow)) continue;
      const pc = (openMidis[s] + f) % 12;
      if (chordPcs.has(pc)) {
        bestFret = f;
        break;
      }
    }
    frets[s] = bestFret;
  }
  return frets;
}

export function getChordVoicing(
  chordName: string,
  tuning: 'standard' | 'drop_d'
): {
  frets: (number | null)[];
  openMidis: number[];
  stringLabels: string[];
  chordNotes: string[];
} {
  const openMidis = TUNING_OPEN_MIDI[tuning];
  const stringLabels = TUNING_LABELS[tuning];
  const parsed = parseChord(chordName);

  let frets: (number | null)[] | undefined;
  if (tuning === 'standard' && STANDARD_SHAPES[chordName]) {
    frets = STANDARD_SHAPES[chordName];
  } else if (tuning === 'drop_d' && STANDARD_SHAPES[chordName]) {
    const base = [...STANDARD_SHAPES[chordName]];
    if (base[0] !== null) {
      base[0] = base[0] + 2; // Compensate low D string (+2 frets)
    }
    frets = base;
  }

  if (!frets && parsed) {
    frets = solveVoicing(parsed.rootPc, parsed.suffix, tuning);
  }
  if (!frets) {
    frets = [null, null, null, null, null, null];
  }

  const chordNotes: string[] = [];
  if (parsed) {
    const intervals = SUFFIX_INTERVALS[parsed.suffix] ?? SUFFIX_INTERVALS[''];
    for (const iv of intervals) {
      chordNotes.push(NOTE_NAMES[(parsed.rootPc + iv) % 12]);
    }
  }

  return { frets, openMidis, stringLabels, chordNotes };
}

interface ChordBadgeProps {
  chord: string;
  tuning: 'standard' | 'drop_d';
  variant?: 'pill' | 'measure';
}

export const ChordBadgeWithTooltip: React.FC<ChordBadgeProps> = React.memo(({
  chord,
  tuning,
  variant = 'pill',
}) => {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; below: boolean } | null>(
    null
  );

  const showTooltip = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const below = rect.top < 250;
    const clampedLeft = Math.max(
      12,
      Math.min(window.innerWidth - 252, rect.left + rect.width / 2 - 120)
    );
    setPos({
      top: below ? rect.bottom + 8 : rect.top - 8,
      left: clampedLeft,
      below,
    });
  };

  const hideTooltip = () => setPos(null);

  useEffect(() => {
    if (!pos) return;
    const onDocPointer = (e: PointerEvent) => {
      if (triggerRef.current && !triggerRef.current.contains(e.target as Node)) {
        setPos(null);
      }
    };
    document.addEventListener('pointerdown', onDocPointer);
    return () => document.removeEventListener('pointerdown', onDocPointer);
  }, [pos]);

  const voicing = pos ? getChordVoicing(chord, tuning) : null;
  const frets = voicing?.frets ?? [];
  const openMidis = voicing?.openMidis ?? [];
  const stringLabels = voicing?.stringLabels ?? [];
  const chordNotes = voicing?.chordNotes ?? [];

  const positiveFrets = frets.filter((f): f is number => f !== null && f > 0);
  const minFret = positiveFrets.length > 0 ? Math.min(...positiveFrets) : 1;
  const maxFret = positiveFrets.length > 0 ? Math.max(...positiveFrets) : 4;
  const baseFret = maxFret <= 4 ? 1 : minFret;
  const numFrets = 4;

  // SVG layout
  const svgW = 156;
  const svgH = 112;
  const padX = 24;
  const padTop = 20;
  const gridW = svgW - padX * 2;
  const gridH = svgH - padTop - 16;
  const strGap = gridW / 5;
  const fretGap = gridH / numFrets;

  return (
    <span
      ref={triggerRef}
      onMouseEnter={showTooltip}
      onMouseLeave={hideTooltip}
      onFocus={showTooltip}
      onBlur={hideTooltip}
      onClick={(e) => {
        e.stopPropagation();
        if (pos) hideTooltip();
        else showTooltip();
      }}
      tabIndex={0}
      className={
        variant === 'measure'
          ? 'inline-flex cursor-help items-center rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300 ring-1 ring-amber-500/35 hover:bg-amber-500/35'
          : 'inline-flex cursor-help items-center rounded-md bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-300 ring-1 ring-amber-500/30 hover:bg-amber-500/30'
      }
    >
      {chord}

      {pos && (
        <div
          style={{
            position: 'fixed',
            top: pos.top,
            left: pos.left,
            transform: pos.below ? 'translateY(0)' : 'translateY(-100%)',
          }}
          className="pointer-events-none z-50 w-60 rounded-xl border border-zinc-700 bg-zinc-900/95 p-3 shadow-2xl shadow-black/80 backdrop-blur-md"
        >
          {/* Header */}
          <div className="mb-2 flex items-baseline justify-between border-b border-zinc-800 pb-1.5">
            <div>
              <span className="text-sm font-extrabold text-amber-300">
                {chord}
              </span>
              {chordNotes.length > 0 && (
                <span className="ml-2 font-mono text-[10px] text-zinc-400">
                  ({chordNotes.join(' · ')})
                </span>
              )}
            </div>
            <span className="text-[9px] uppercase tracking-wider text-zinc-500">
              {tuning === 'drop_d' ? 'Drop D' : 'Std'}
            </span>
          </div>

          {/* Fretboard SVG Diagram */}
          <div className="flex justify-center">
            <svg width={svgW} height={svgH} className="overflow-visible">
              {/* Nut or starting fret indicator */}
              {baseFret === 1 ? (
                <line
                  x1={padX}
                  y1={padTop}
                  x2={padX + gridW}
                  y2={padTop}
                  stroke="#e4e4e7"
                  strokeWidth={3}
                />
              ) : (
                <text
                  x={padX - 8}
                  y={padTop + fretGap * 0.65}
                  textAnchor="end"
                  className="fill-amber-300 font-mono text-[10px] font-bold"
                >
                  {baseFret}fr
                </text>
              )}

              {/* Fret lines */}
              {Array.from({ length: numFrets + 1 }).map((_, fIdx) => (
                <line
                  key={`f-${fIdx}`}
                  x1={padX}
                  y1={padTop + fIdx * fretGap}
                  x2={padX + gridW}
                  y2={padTop + fIdx * fretGap}
                  stroke="#3f3f46"
                  strokeWidth={1}
                />
              ))}

              {/* 6 Strings (6 = low E on left, 1 = high e on right) */}
              {stringLabels.map((lbl, sIdx) => {
                const x = padX + sIdx * strGap;
                const fretVal = frets[sIdx];
                return (
                  <g key={`s-${sIdx}`}>
                    <line
                      x1={x}
                      y1={padTop}
                      x2={x}
                      y2={padTop + gridH}
                      stroke="#71717a"
                      strokeWidth={sIdx < 3 ? 1.5 : 1}
                    />
                    {/* String label at bottom */}
                    <text
                      x={x}
                      y={padTop + gridH + 12}
                      textAnchor="middle"
                      className="fill-zinc-400 font-mono text-[9px] font-bold"
                    >
                      {lbl}
                    </text>

                    {/* Open / Muted / Fretted marker */}
                    {fretVal === null ? (
                      <text
                        x={x}
                        y={padTop - 6}
                        textAnchor="middle"
                        className="fill-rose-400 font-mono text-[10px] font-bold"
                      >
                        ×
                      </text>
                    ) : fretVal === 0 ? (
                      <circle
                        cx={x}
                        cy={padTop - 9}
                        r={3.8}
                        fill="none"
                        stroke="#34d399"
                        strokeWidth={1.5}
                      />
                    ) : (
                      <g>
                        <circle
                          cx={x}
                          cy={
                            padTop +
                            (fretVal - baseFret + 0.5) * fretGap
                          }
                          r={6.5}
                          className="fill-amber-400"
                        />
                        <text
                          x={x}
                          y={
                            padTop +
                            (fretVal - baseFret + 0.5) * fretGap +
                            3
                          }
                          textAnchor="middle"
                          className="fill-zinc-950 font-mono text-[8.5px] font-extrabold"
                        >
                          {fretVal}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Per-string Fret & Note List */}
          <div className="mt-1.5 grid grid-cols-3 gap-1 border-t border-zinc-800 pt-1.5 font-mono text-[9.5px]">
            {stringLabels.map((lbl, idx) => {
              const f = frets[idx];
              const strNum = 6 - idx;
              const note =
                f !== null
                  ? NOTE_NAMES[(openMidis[idx] + f) % 12]
                  : 'mute';
              return (
                <div
                  key={`info-${idx}`}
                  className="flex items-center justify-between rounded bg-zinc-950/80 px-1.5 py-0.5 text-zinc-300"
                >
                  <span className="text-zinc-500">
                    {strNum}
                    {lbl}
                  </span>
                  <span
                    className={
                      f === null
                        ? 'text-rose-400'
                        : f === 0
                        ? 'text-emerald-400 font-bold'
                        : 'text-amber-300 font-bold'
                    }
                  >
                    {f === null ? '×' : `${f}(${note})`}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </span>
  );
});
