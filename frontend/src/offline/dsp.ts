import * as ort from 'onnxruntime-web';
import type {
  GuitarTabResponse,
  MixerMode,
  RhythmType,
  StemInfo,
  TabMeasure,
  TabNote,
  VocalAnalysisResponse,
  VocalContourPoint,
  VocalNote,
} from '../types';
import { computeWaveformPeaks, encodeWavBlob } from './wavEncode';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_FRIENDLY = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

const RHYTHM_BEATS: Record<RhythmType, number> = {
  '4/4': 4,
  '3/4': 3,
  '6/8': 6,
  '12/8': 12,
};

export const RHYTHM_LABELS: Record<RhythmType, string> = {
  '4/4': '4/4 (Common / Tangos / Rumba)',
  '3/4': '3/4 (Waltz / Fandangos)',
  '6/8': '6/8 (Compound / Sevillanas)',
  '12/8': '12/8 (Compás: Bulerías / Soleá)',
};

function midiToNoteName(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${octave}`;
}

export async function decodeAudioToStereo44k(
  arrayBuffer: ArrayBuffer
): Promise<{ left: Float32Array; right: Float32Array; sampleRate: number; duration: number }> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const tmpCtx = new AudioCtx();
  const decoded = await tmpCtx.decodeAudioData(arrayBuffer.slice(0));
  await tmpCtx.close().catch(() => {});

  const targetSr = 44100;
  if (decoded.sampleRate === targetSr) {
    const left = new Float32Array(decoded.getChannelData(0));
    const right =
      decoded.numberOfChannels > 1
        ? new Float32Array(decoded.getChannelData(1))
        : new Float32Array(left);
    return { left, right, sampleRate: targetSr, duration: decoded.duration };
  }

  const targetLen = Math.max(1, Math.round(decoded.duration * targetSr));
  const offline = new OfflineAudioContext(2, targetLen, targetSr);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return {
    left: new Float32Array(rendered.getChannelData(0)),
    right: new Float32Array(rendered.getChannelData(1)),
    sampleRate: targetSr,
    duration: rendered.duration,
  };
}

function biquadFilter(
  input: Float32Array,
  sr: number,
  cutoffHz: number,
  type: 'lowpass' | 'highpass' | 'bandpass',
  q = 0.7071
): Float32Array {
  const w0 = (2 * Math.PI * cutoffHz) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);

  let b0 = 0,
    b1 = 0,
    b2 = 0,
    a0 = 1,
    a1 = 0,
    a2 = 0;

  if (type === 'lowpass') {
    b0 = (1 - cosW0) / 2;
    b1 = 1 - cosW0;
    b2 = (1 - cosW0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'highpass') {
    b0 = (1 + cosW0) / 2;
    b1 = -(1 + cosW0);
    b2 = (1 + cosW0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  }

  const nb0 = b0 / a0;
  const nb1 = b1 / a0;
  const nb2 = b2 / a0;
  const na1 = a1 / a0;
  const na2 = a2 / a0;

  const out = new Float32Array(input.length);
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x0 = input[i];
    const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

export function deriveFlamencoStemsFromBase(
  baseStems: Record<string, { left: Float32Array; right: Float32Array }>,
  sr: number,
  jobId: string
): { flamencoStems: StemInfo[]; extraBlobs: Record<string, Blob> } {
  const drums = baseStems.drums;
  const other = baseStems.other;
  const piano = baseStems.piano;
  const n = drums.left.length;

  // High-pass drums at 1150 Hz -> Palmas; residual -> Cajón
  const palmasL = biquadFilter(drums.left, sr, 1150, 'highpass');
  const palmasR = biquadFilter(drums.right, sr, 1150, 'highpass');
  const cajonL = new Float32Array(n);
  const cajonR = new Float32Array(n);
  const jaleoL = new Float32Array(n);
  const jaleoR = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    cajonL[i] = Math.max(-1, Math.min(1, drums.left[i] - palmasL[i]));
    cajonR[i] = Math.max(-1, Math.min(1, drums.right[i] - palmasR[i]));
    jaleoL[i] = Math.max(-1, Math.min(1, piano.left[i] + other.left[i]));
    jaleoR[i] = Math.max(-1, Math.min(1, piano.right[i] + other.right[i]));
  }

  const derived: Record<string, { left: Float32Array; right: Float32Array }> = {
    guitar: baseStems.guitar,
    vocals: baseStems.vocals,
    palmas: { left: palmasL, right: palmasR },
    cajon: { left: cajonL, right: cajonR },
    bass: baseStems.bass,
    jaleo: { left: jaleoL, right: jaleoR },
  };

  const meta: Record<string, [string, string]> = {
    guitar: ['Guitarra (Guitar)', '#f59e0b'],
    vocals: ['Cante (Singing)', '#ec4899'],
    palmas: ['Palmas (Claps)', '#eab308'],
    cajon: ['Cajón & Zapateado', '#06b6d4'],
    bass: ['Bajo (Bass)', '#8b5cf6'],
    jaleo: ['Jaleo / Accomp.', '#10b981'],
  };

  const flamencoStems: StemInfo[] = [];
  const extraBlobs: Record<string, Blob> = {};

  for (const name of ['guitar', 'vocals', 'palmas', 'cajon', 'bass', 'jaleo']) {
    const ch = derived[name];
    const [label, color] = meta[name];
    if (name === 'palmas' || name === 'cajon' || name === 'jaleo') {
      extraBlobs[name] = encodeWavBlob(ch.left, ch.right, sr);
    }
    flamencoStems.push({
      name,
      label,
      color,
      url: `/offline/${jobId}/${name}.wav`,
      peaks: computeWaveformPeaks(ch.left, ch.right),
    });
  }

  return { flamencoStems, extraBlobs };
}

/** Fast mid/side + spectral-band offline fallback when running in pure WebView PWA (without native Demucs). */
export function separateFallbackBandsOffline(
  left: Float32Array,
  right: Float32Array,
  sr: number
): Record<string, { left: Float32Array; right: Float32Array }> {
  const n = left.length;
  const mid = new Float32Array(n);
  const side = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mid[i] = 0.5 * (left[i] + right[i]);
    side[i] = 0.5 * (left[i] - right[i]);
  }

  const bassM = biquadFilter(mid, sr, 180, 'lowpass');
  const vocalsM = biquadFilter(biquadFilter(mid, sr, 240, 'highpass'), sr, 3600, 'lowpass');
  const highM = biquadFilter(mid, sr, 3600, 'highpass');

  const guitarL = new Float32Array(n);
  const guitarR = new Float32Array(n);
  const drumsL = new Float32Array(n);
  const drumsR = new Float32Array(n);
  const pianoL = new Float32Array(n);
  const pianoR = new Float32Array(n);
  const otherL = new Float32Array(n);
  const otherR = new Float32Array(n);

  const sideGuitar = biquadFilter(biquadFilter(side, sr, 160, 'highpass'), sr, 4200, 'lowpass');

  for (let i = 0; i < n; i++) {
    guitarL[i] = Math.max(-1, Math.min(1, 0.45 * vocalsM[i] + 0.85 * sideGuitar[i]));
    guitarR[i] = Math.max(-1, Math.min(1, 0.45 * vocalsM[i] - 0.85 * sideGuitar[i]));
    drumsL[i] = Math.max(-1, Math.min(1, 0.55 * bassM[i] + highM[i]));
    drumsR[i] = drumsL[i];
    pianoL[i] = Math.max(-1, Math.min(1, 0.5 * side[i]));
    pianoR[i] = Math.max(-1, Math.min(1, -0.5 * side[i]));
    otherL[i] = Math.max(-1, Math.min(1, left[i] - 0.7 * vocalsM[i] - bassM[i]));
    otherR[i] = Math.max(-1, Math.min(1, right[i] - 0.7 * vocalsM[i] - bassM[i]));
  }

  return {
    vocals: { left: vocalsM, right: vocalsM },
    guitar: { left: guitarL, right: guitarR },
    bass: { left: bassM, right: bassM },
    drums: { left: drumsL, right: drumsR },
    piano: { left: pianoL, right: pianoR },
    other: { left: otherL, right: otherR },
  };
}

export function detectRhythmAndBpmOffline(
  left: Float32Array,
  right: Float32Array,
  sr: number,
  mode: MixerMode,
  forcedRhythm: 'auto' | RhythmType = 'auto'
): {
  bpm: number;
  rawBpm: number;
  beatOffset: number;
  rhythm: RhythmType;
  rhythmLabel: string;
} {
  const maxSamples = Math.min(left.length, sr * 60);
  const hop = 512;
  const nFrames = Math.max(1, Math.floor(maxSamples / hop));
  const onset = new Float32Array(nFrames);

  let prevEnergy = 0;
  for (let f = 0; f < nFrames; f++) {
    const start = f * hop;
    const end = Math.min(maxSamples, start + hop);
    let e = 0;
    for (let i = start; i < end; i++) {
      const m = 0.5 * (left[i] + right[i]);
      e += m * m;
    }
    e = Math.sqrt(e / Math.max(1, end - start));
    onset[f] = Math.max(0, e - prevEnergy);
    prevEnergy = e * 0.85;
  }

  const fps = sr / hop;
  let bestBpm = 120;
  let bestScore = -1;
  for (let candBpm = 60; candBpm <= 190; candBpm += 1) {
    const lag = Math.round((60 / candBpm) * fps);
    if (lag <= 2 || lag >= nFrames - 4) continue;
    let corr = 0;
    for (let i = 0; i < nFrames - lag; i++) {
      corr += onset[i] * onset[i + lag];
    }
    if (corr > bestScore) {
      bestScore = corr;
      bestBpm = candBpm;
    }
  }

  const chosen: RhythmType =
    forcedRhythm !== 'auto'
      ? forcedRhythm
      : mode === 'flamenco'
      ? '12/8'
      : '4/4';

  let calBpm = bestBpm;
  if (chosen === '12/8') {
    while (calBpm < 115) calBpm *= 2;
    while (calBpm > 240) calBpm *= 0.5;
  } else if (chosen === '6/8') {
    while (calBpm < 105) calBpm *= 2;
    while (calBpm > 220) calBpm *= 0.5;
  } else {
    while (calBpm < 68) calBpm *= 2;
    while (calBpm > 178) calBpm *= 0.5;
  }

  // Refine BPM +/- 3 BPM & align phase onto onset peaks
  let refinedBpm = calBpm;
  let bestPhi = 0;
  let bestAlign = -1;
  const maxT = nFrames / fps;
  for (let cb = calBpm - 3; cb <= calBpm + 3; cb += 0.25) {
    const period = 60 / cb;
    for (let p = 0; p < 40; p++) {
      const phi = (p / 40) * period;
      let sum = 0;
      let cnt = 0;
      for (let t = phi; t < maxT - 0.02; t += period) {
        const idx = Math.min(nFrames - 1, Math.round(t * fps));
        sum += onset[idx];
        cnt++;
      }
      const avg = cnt > 0 ? sum / cnt : 0;
      if (avg > bestAlign) {
        bestAlign = avg;
        refinedBpm = cb;
        bestPhi = phi;
      }
    }
  }

  return {
    bpm: Number(refinedBpm.toFixed(1)),
    rawBpm: Number(bestBpm.toFixed(1)),
    beatOffset: Number(bestPhi.toFixed(3)),
    rhythm: chosen,
    rhythmLabel: RHYTHM_LABELS[chosen],
  };
}

function downsampleMono(
  left: Float32Array,
  right: Float32Array,
  origSr: number,
  targetSr: number
): Float32Array {
  const ratio = origSr / targetSr;
  const outLen = Math.floor(left.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(left.length - 1, i0 + 1);
    const frac = pos - i0;
    const m0 = 0.5 * (left[i0] + right[i0]);
    const m1 = 0.5 * (left[i1] + right[i1]);
    out[i] = m0 + (m1 - m0) * frac;
  }
  return out;
}

export function analyzeVocalsOffline(
  jobId: string,
  left: Float32Array,
  right: Float32Array,
  sr: number,
  bpm: number,
  beatOffset: number,
  mode: MixerMode,
  sensitivity: number,
  rhythm: RhythmType
): VocalAnalysisResponse {
  const targetSr = 16000;
  const mono = downsampleMono(left, right, sr, targetSr);
  const hop = 512;
  const frameLen = 1024;
  const minTau = Math.floor(targetSr / 1046.5); // ~C6
  const maxTau = Math.floor(targetSr / 82.4); // ~E2
  const nFrames = Math.max(0, Math.floor((mono.length - frameLen - maxTau) / hop));
  const safeBpm = bpm > 20 ? bpm : 120;
  const barSec = (60 / safeBpm) * (RHYTHM_BEATS[rhythm] ?? 4);

  const f0s = new Float32Array(nFrames);
  const rmsArr = new Float32Array(nFrames);
  const voiced = new Uint8Array(nFrames);

  let maxRms = 1e-6;
  for (let f = 0; f < nFrames; f++) {
    const off = f * hop;
    let sumSq = 0;
    for (let i = 0; i < frameLen; i++) {
      const s = mono[off + i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / frameLen);
    rmsArr[f] = rms;
    if (rms > maxRms) maxRms = rms;
  }

  const minRms = Math.max(0.002, maxRms * (0.16 - sensitivity * 0.12));
  const cmndfThreshold = 0.12 + sensitivity * 0.14;
  const diff = new Float32Array(maxTau + 1);

  for (let f = 0; f < nFrames; f++) {
    if (rmsArr[f] < minRms) continue;
    const off = f * hop;
    diff[0] = 1;
    let runningSum = 0;
    let bestTau = -1;

    for (let tau = 1; tau <= maxTau; tau++) {
      let d = 0;
      for (let j = 0; j < frameLen; j++) {
        const delta = mono[off + j] - mono[off + j + tau];
        d += delta * delta;
      }
      runningSum += d;
      diff[tau] = runningSum > 0 ? (d * tau) / runningSum : 1;
    }

    for (let tau = minTau; tau < maxTau; tau++) {
      if (diff[tau] < cmndfThreshold && diff[tau] <= diff[tau + 1]) {
        bestTau = tau;
        break;
      }
    }
    if (bestTau === -1) {
      let minVal = 1;
      for (let tau = minTau; tau <= maxTau; tau++) {
        if (diff[tau] < minVal) {
          minVal = diff[tau];
          bestTau = tau;
        }
      }
      if (minVal > cmndfThreshold + 0.08) bestTau = -1;
    }

    if (bestTau > 0) {
      f0s[f] = targetSr / bestTau;
      voiced[f] = 1;
    }
  }

  const frameDur = hop / targetSr;
  const contour: VocalContourPoint[] = [];
  for (let f = 0; f < nFrames; f += 3) {
    const t = Number((f * frameDur).toFixed(2));
    if (voiced[f]) {
      const hz = f0s[f];
      const midiF = 69 + 12 * Math.log2(hz / 440);
      const midiInt = Math.round(midiF);
      contour.push({
        time: t,
        hz: Number(hz.toFixed(1)),
        midi: Number(midiF.toFixed(2)),
        note_name: midiToNoteName(midiInt),
        cents: Math.round((midiF - midiInt) * 100),
      });
    } else {
      contour.push({ time: t, cents: 0 });
    }
  }

  const notes: VocalNote[] = [];
  let seg: number[] = [];
  const flush = () => {
    if (seg.length === 0) return;
    const startT = seg[0] * frameDur;
    const endT = (seg[seg.length - 1] + 1) * frameDur;
    const dur = endT - startT;
    if (dur >= 0.065) {
      const midis = seg.map((idx) => 69 + 12 * Math.log2(f0s[idx] / 440)).sort((a, b) => a - b);
      const med = midis[Math.floor(midis.length / 2)];
      const midiInt = Math.round(med);
      if (midiInt >= 36 && midiInt <= 88) {
        const hz = 440 * Math.pow(2, (med - 69) / 12);
        const rel = Math.max(0, startT - beatOffset);
        notes.push({
          time: Number(startT.toFixed(3)),
          end_time: Number(endT.toFixed(3)),
          duration: Number(dur.toFixed(3)),
          measure: Math.floor(rel / barSec) + 1,
          midi: midiInt,
          note_name: midiToNoteName(midiInt),
          avg_hz: Number(hz.toFixed(1)),
          cents_offset: Math.round((med - midiInt) * 100),
          vibrato_cents: 0,
          confidence: 0.85,
        });
      }
    }
    seg = [];
  };

  for (let f = 0; f < nFrames; f++) {
    if (!voiced[f]) {
      flush();
      continue;
    }
    if (seg.length === 0) {
      seg.push(f);
      continue;
    }
    const anchor = 69 + 12 * Math.log2(f0s[seg[0]] / 440);
    const cur = 69 + 12 * Math.log2(f0s[f] / 440);
    if (Math.abs(cur - anchor) <= 0.7) {
      seg.push(f);
    } else {
      flush();
      seg.push(f);
    }
  }
  flush();

  if (notes.length === 0) {
    return {
      job_id: jobId,
      mode,
      bpm: safeBpm,
      time_signature: rhythm,
      lowest_note: null,
      highest_note: null,
      dominant_notes: [],
      detected_scale: 'No singing detected',
      note_count: 0,
      notes: [],
      contour,
    };
  }

  let low = notes[0];
  let high = notes[0];
  const counts = new Map<string, number>();
  const pcVec = new Float32Array(12);
  for (const n of notes) {
    if (n.midi < low.midi) low = n;
    if (n.midi > high.midi) high = n;
    counts.set(n.note_name, (counts.get(n.note_name) ?? 0) + n.duration);
    pcVec[n.midi % 12] += n.duration;
  }
  const dominant = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name]) => name);

  const { scale } = analyzeScaleAndCadenceOffline(pcVec, [], mode);

  return {
    job_id: jobId,
    mode,
    bpm: safeBpm,
    time_signature: rhythm,
    lowest_note: low.note_name,
    highest_note: high.note_name,
    dominant_notes: dominant,
    detected_scale: scale,
    note_count: notes.length,
    notes,
    contour,
  };
}

let cachedBasicPitchSession: ort.InferenceSession | null = null;

async function getBasicPitchSession(): Promise<ort.InferenceSession> {
  if (!cachedBasicPitchSession) {
    ort.env.wasm.numThreads = 1;
    cachedBasicPitchSession = await ort.InferenceSession.create('/models/nmp.onnx', {
      executionProviders: ['wasm'],
    });
  }
  return cachedBasicPitchSession;
}

function analyzeScaleAndCadenceOffline(
  pcVec: Float32Array,
  measureChords: (string | null)[],
  mode: MixerMode
): { scale: string; cadence: string | null } {
  const weights =
    mode === 'flamenco'
      ? [
          ['Phrygian', [1, 0.9, 0.1, 0.85, 0.2, 0.85, 0.1, 0.95, 0.85, 0.1, 0.85, 0.1]],
          ['Phrygian Dominant', [1, 0.9, 0.1, 0.15, 0.9, 0.85, 0.1, 0.95, 0.85, 0.1, 0.85, 0.1]],
        ]
      : [
          ['Major', [1, 0.1, 0.85, 0.1, 0.9, 0.85, 0.1, 0.95, 0.1, 0.85, 0.1, 0.85]],
          ['Natural Minor', [1, 0.1, 0.85, 0.9, 0.1, 0.85, 0.1, 0.95, 0.85, 0.1, 0.85, 0.1]],
        ];

  let bestScore = -1;
  let bestRoot = 4;
  let bestName = mode === 'flamenco' ? 'Phrygian' : 'Natural Minor';
  for (let root = 0; root < 12; root++) {
    for (const [name, pat] of weights as [string, number[]][]) {
      let dot = 0;
      for (let i = 0; i < 12; i++) {
        dot += pcVec[(root + i) % 12] * pat[i];
      }
      if (dot > bestScore) {
        bestScore = dot;
        bestRoot = root;
        bestName = name;
      }
    }
  }
  const rootLbl = bestName.includes('Phrygian')
    ? FLAT_FRIENDLY[bestRoot]
    : NOTE_NAMES[bestRoot];
  const scale = `${rootLbl} ${bestName}`;

  const seq: { root: number; name: string }[] = [];
  for (const ch of measureChords) {
    if (!ch) continue;
    const m = ch.match(/^([A-G](?:#|b)?)/);
    if (!m) continue;
    const idx = Math.max(NOTE_NAMES.indexOf(m[1]), FLAT_FRIENDLY.indexOf(m[1]));
    if (idx >= 0 && (seq.length === 0 || seq[seq.length - 1].root !== idx)) {
      seq.push({ root: idx, name: ch });
    }
  }

  let cadence: string | null = null;
  const roots = seq.map((s) => s.root);
  for (const tonic of [bestRoot, 4, 9, 6, 11, 1]) {
    const iv = (tonic + 5) % 12;
    const biii = (tonic + 3) % 12;
    const bii = (tonic + 1) % 12;
    for (let i = 0; i <= roots.length - 4; i++) {
      if (
        roots[i] === iv &&
        roots[i + 1] === biii &&
        roots[i + 2] === bii &&
        roots[i + 3] === tonic
      ) {
        cadence = `Andalusian Cadence: ${seq
          .slice(i, i + 4)
          .map((s) => s.name)
          .join(' -> ')} (iv - bIII - bII - I)`;
        break;
      }
    }
    if (cadence) break;
  }
  if (!cadence) {
    for (const tonic of [bestRoot, 4, 9]) {
      const bii = (tonic + 1) % 12;
      for (let i = 0; i < roots.length - 1; i++) {
        if (roots[i] === bii && roots[i + 1] === tonic) {
          cadence = `Phrygian Cadence: ${seq[i].name} -> ${seq[i + 1].name} (bII - I)`;
          break;
        }
      }
      if (cadence) break;
    }
  }
  if (!cadence && seq.length >= 2) {
    cadence = `Progression: ${seq
      .slice(0, 4)
      .map((s) => s.name)
      .join(' -> ')}`;
  }

  return { scale, cadence };
}

function matchMeasureChord(pcVec: Float32Array, mode: MixerMode): string | null {
  let norm = 0;
  for (let i = 0; i < 12; i++) norm += pcVec[i] * pcVec[i];
  norm = Math.sqrt(norm);
  if (norm < 1e-5) return null;

  const templates: [string, number[]][] = [
    ['', [0, 4, 7]],
    ['m', [0, 3, 7]],
    ['7', [0, 4, 7, 10]],
    ['m7', [0, 3, 7, 10]],
    ['maj7', [0, 4, 7, 11]],
  ];
  if (mode === 'flamenco') templates.push(['7b9', [0, 4, 7, 10, 1]]);

  let bestScore = -1;
  let bestChord: string | null = null;
  for (let root = 0; root < 12; root++) {
    for (const [suffix, ivs] of templates) {
      let hit = 0;
      let miss = 0;
      const inChord = new Set(ivs.map((iv) => (root + iv) % 12));
      for (let pc = 0; pc < 12; pc++) {
        const v = pcVec[pc] / norm;
        if (inChord.has(pc)) hit += v;
        else miss += v;
      }
      const score = hit / Math.sqrt(ivs.length) - 0.14 * miss - 0.035 * Math.max(0, ivs.length - 3);
      if (score > bestScore) {
        bestScore = score;
        const lbl = suffix === '' || suffix === '7' || suffix === '7b9' ? FLAT_FRIENDLY[root] : NOTE_NAMES[root];
        bestChord = `${lbl}${suffix}`;
      }
    }
  }
  return bestScore >= 0.4 ? bestChord : null;
}

export async function generateGuitarTabOffline(
  jobId: string,
  guitarLeft: Float32Array,
  guitarRight: Float32Array,
  sr: number,
  bpm: number,
  beatOffset: number,
  duration: number,
  options: {
    tuning: 'standard' | 'drop_d';
    sensitivity: number;
    quantize_subdivision: 8 | 16;
    mode: MixerMode;
    rhythm: RhythmType;
  }
): Promise<GuitarTabResponse> {
  const sess = await getBasicPitchSession();
  const mono22k = downsampleMono(guitarLeft, guitarRight, sr, 22050);

  const WIN = 43844;
  const HOP_SAMPLES = 43844 - 30 * 256; // 36164 samples (~1.64s stride)
  const FRAMES_PER_WIN = 172;
  const FRAME_DT = 256 / 22050; // ~0.01161s per frame
  const onsetThresh = Math.max(0.2, Math.min(0.8, 0.8 - options.sensitivity * 0.5));

  const openMidis =
    options.tuning === 'drop_d'
      ? [64, 59, 55, 50, 45, 38]
      : [64, 59, 55, 50, 45, 40];
  const stringLabels =
    options.tuning === 'drop_d'
      ? ['e', 'B', 'G', 'D', 'A', 'D']
      : ['e', 'B', 'G', 'D', 'A', 'E'];
  const minMidi = Math.min(...openMidis);
  const maxMidi = Math.max(...openMidis) + 22;

  const rawEvents: { time: number; midi: number; amp: number }[] = [];

  for (let start = 0; start < mono22k.length; start += HOP_SAMPLES) {
    const winBuf = new Float32Array(WIN);
    const copyLen = Math.min(WIN, mono22k.length - start);
    winBuf.set(mono22k.subarray(start, start + copyLen), 0);

    const inputTensor = new ort.Tensor('float32', winBuf, [1, WIN, 1]);
    const out = await sess.run({ 'serving_default_input_2:0': inputTensor });
    const onsets = out['StatefulPartitionedCall:2'].data as Float32Array;
    const notesAct = out['StatefulPartitionedCall:1'].data as Float32Array;

    const winStartSec = start / 22050;
    for (let f = 2; f < FRAMES_PER_WIN - 2; f++) {
      const tSec = winStartSec + f * FRAME_DT;
      for (let k = 0; k < 88; k++) {
        const midi = k + 21;
        if (midi < minMidi || midi > maxMidi) continue;
        const idx = f * 88 + k;
        const on = onsets[idx];
        const act = notesAct[idx];
        if (
          on >= onsetThresh &&
          act >= onsetThresh * 0.7 &&
          on >= onsets[(f - 1) * 88 + k] &&
          on >= onsets[(f + 1) * 88 + k]
        ) {
          rawEvents.push({ time: tSec, midi, amp: Math.min(1, on) });
        }
      }
    }
  }

  rawEvents.sort((a, b) => a.time - b.time || b.amp - a.amp);

  // Deduplicate simultaneous notes within 50ms
  const deduped: { time: number; midi: number; amp: number }[] = [];
  for (const ev of rawEvents) {
    const dup = deduped.find(
      (d) => d.midi === ev.midi && Math.abs(d.time - ev.time) < 0.05
    );
    if (!dup) deduped.push(ev);
  }

  const safeBpm = bpm > 20 ? bpm : 120;
  const beatsPerMeasure = RHYTHM_BEATS[options.rhythm] ?? 4;
  const beatSec = 60 / safeBpm;
  const barSec = beatSec * beatsPerMeasure;
  const totalBars = Math.max(1, Math.ceil(Math.max(0.1, duration - beatOffset) / barSec));

  const measureNotesMap: TabNote[][] = Array.from({ length: totalBars }, () => []);
  const measurePc: Float32Array[] = Array.from(
    { length: totalBars },
    () => new Float32Array(12)
  );

  let prevHand = 3;
  for (const ev of deduped) {
    const rel = Math.max(0, ev.time - beatOffset);
    const mIdx = Math.min(totalBars, Math.floor(rel / barSec) + 1);
    const beat = Math.max(
      1,
      Math.min(beatsPerMeasure + 0.99, 1 + (rel - (mIdx - 1) * barSec) / beatSec)
    );

    let bestStr = 1;
    let bestFret = 0;
    let bestCost = 1e9;
    for (let s = 0; s < 6; s++) {
      const f = ev.midi - openMidis[s];
      if (f >= 0 && f <= 22) {
        const cost = f === 0 ? 0.5 : Math.abs(f - prevHand) + Math.max(0, f - 12) * 0.5;
        if (cost < bestCost) {
          bestCost = cost;
          bestStr = s + 1;
          bestFret = f;
        }
      }
    }
    if (bestFret > 0) prevHand = bestFret;

    measurePc[mIdx - 1][ev.midi % 12] += ev.amp;
    measureNotesMap[mIdx - 1].push({
      time: Number(ev.time.toFixed(3)),
      duration: 0.25,
      measure: mIdx,
      beat: Number(beat.toFixed(2)),
      string: bestStr,
      fret: bestFret,
      midi: ev.midi,
      note_name: midiToNoteName(ev.midi),
      velocity: Number(ev.amp.toFixed(2)),
    });
  }

  const globalPc = new Float32Array(12);
  const measureChords: (string | null)[] = [];
  const chordsUsed: string[] = [];
  const measures: TabMeasure[] = [];

  for (let i = 0; i < totalBars; i++) {
    for (let pc = 0; pc < 12; pc++) globalPc[pc] += measurePc[i][pc];
    const chord = matchMeasureChord(measurePc[i], options.mode);
    measureChords.push(chord);
    if (chord && !chordsUsed.includes(chord)) chordsUsed.push(chord);

    const mStart = beatOffset + i * barSec;
    measures.push({
      index: i + 1,
      start_time: Number(mStart.toFixed(3)),
      end_time: Number((mStart + barSec).toFixed(3)),
      chord,
      notes: measureNotesMap[i],
    });
  }

  const { scale, cadence } = analyzeScaleAndCadenceOffline(
    globalPc,
    measureChords,
    options.mode
  );

  const asciiLines: string[] = [];
  const slotsPerBeat = beatsPerMeasure >= 6 || options.quantize_subdivision === 8 ? 2 : 4;
  const slotsPerBar = beatsPerMeasure * slotsPerBeat;
  for (let r = 0; r < measures.length; r += 2) {
    const chunk = measures.slice(r, r + 2);
    let hdr = '  ';
    const lines = stringLabels.map((l) => `${l}|`);
    for (const m of chunk) {
      const slots: Record<number, string>[] = Array.from({ length: slotsPerBar }, () => ({}));
      for (const note of m.notes) {
        const slot = Math.max(0, Math.min(slotsPerBar - 1, Math.round((note.beat - 1) * slotsPerBeat)));
        slots[slot][note.string - 1] = String(note.fret);
      }
      hdr += `M${m.index}${m.chord ? ` [${m.chord}]` : ''}`.padEnd(slotsPerBar * 2 + 1, ' ');
      for (let s = 0; s < 6; s++) {
        let barStr = '';
        for (let sl = 0; sl < slotsPerBar; sl++) {
          barStr += (slots[sl][s] ?? '-').padEnd(2, '-');
        }
        lines[s] += `${barStr}|`;
      }
    }
    asciiLines.push(hdr.trimEnd(), ...lines, '');
  }

  return {
    job_id: jobId,
    mode: options.mode,
    tuning: options.tuning,
    tuning_label:
      options.tuning === 'drop_d' ? 'Drop D (D A D G B e)' : 'Standard (E A D G B e)',
    bpm: safeBpm,
    time_signature: options.rhythm,
    beats_per_measure: beatsPerMeasure,
    chords_used: chordsUsed.slice(0, 12),
    detected_scale: scale,
    cadence,
    measures,
    ascii_tab: asciiLines.join('\n').trim(),
    note_count: deduped.length,
  };
}
