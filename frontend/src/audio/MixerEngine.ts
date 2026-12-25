import { Capacitor } from '@capacitor/core';
import { SimpleFilter, SoundTouch } from 'soundtouchjs';
import { resolveApiUrl } from '../api';
import { getOfflineStemBlobs } from '../offline/offlineLibrary';
import type { ChannelState, RhythmType, StemInfo } from '../types';

interface LoadedStem {
  name: string;
  left: Float32Array;
  right: Float32Array;
  length: number;
}

class SingleStemSource {
  public position = 0;
  private stem: LoadedStem;

  constructor(stem: LoadedStem) {
    this.stem = stem;
  }

  public extract(target: Float32Array, numFrames = 0, position = 0): number {
    this.position = position;
    if (position >= this.stem.length) return 0;
    const avail = Math.min(numFrames, this.stem.length - position);
    const { left, right } = this.stem;
    for (let i = 0; i < avail; i++) {
      const idx = position + i;
      target[i * 2] = left[idx];
      target[i * 2 + 1] = right[idx];
    }
    return avail;
  }
}

interface StemPitchPipe {
  soundTouch: SoundTouch;
  filter: SimpleFilter;
  lastSemi: number;
  syncedPos: number;
}

interface MetronomeConfig {
  enabled: boolean;
  sampleRate: number;
  baseBpm: number;
  beatOffset: number;
  beatsPerCycle: number;
  compasPattern: 'traditional' | 'bulerias';
}

function attachZeroGcFill(filter: SimpleFilter) {
  const f = filter as unknown as {
    sourceSound: { extract: (t: Float32Array, n: number, p: number) => number };
    inputBuffer: { putSamples: (s: Float32Array, o: number, n: number) => void };
    _sourcePosition: number;
    fillInputBuffer: (n?: number) => void;
  };
  let reusable = new Float32Array(32768);
  f.fillInputBuffer = (numFrames = 0) => {
    const needed = numFrames * 2;
    if (reusable.length < needed) {
      reusable = new Float32Array(needed);
    }
    const extracted = f.sourceSound.extract(reusable, numFrames, f._sourcePosition);
    f._sourcePosition += extracted;
    f.inputBuffer.putSamples(reusable, 0, extracted);
  };
}

class MultiStemBufferSource {
  private stems: LoadedStem[];
  private channels: Record<string, ChannelState> = {};
  private levels: Record<string, number> = {};
  private pitchPipes: Record<string, StemPitchPipe> = {};
  private scratch = new Float32Array(16384);
  private metro: MetronomeConfig = {
    enabled: false,
    sampleRate: 44100,
    baseBpm: 120,
    beatOffset: 0,
    beatsPerCycle: 4,
    compasPattern: 'traditional',
  };
  public position = 0;
  public totalLength = 0;

  constructor(stems: LoadedStem[], channels: Record<string, ChannelState>) {
    this.stems = stems;
    this.channels = channels;
    this.totalLength = stems.reduce((max, s) => Math.max(max, s.length), 0);
    for (const s of stems) {
      this.levels[s.name] = 0;
    }
  }

  public setMetronomeConfig(cfg: Partial<MetronomeConfig>) {
    this.metro = { ...this.metro, ...cfg };
  }

  public hasAnyPitchShift(): boolean {
    for (const ch of Object.values(this.channels)) {
      if ((ch.pitchSemitones ?? 0) !== 0 && !ch.muted) return true;
    }
    return false;
  }

  private _getOrCreatePipe(stem: LoadedStem, semi: number, position: number): StemPitchPipe {
    let pipe = this.pitchPipes[stem.name];
    if (!pipe) {
      const st = new SoundTouch();
      st.tempo = 1.0;
      st.pitchSemitones = semi;
      const src = new SingleStemSource(stem);
      const filter = new SimpleFilter(src, st);
      attachZeroGcFill(filter);
      filter.sourcePosition = position;
      pipe = { soundTouch: st, filter, lastSemi: semi, syncedPos: position };
      this.pitchPipes[stem.name] = pipe;
    }
    if (pipe.lastSemi !== semi) {
      pipe.soundTouch.pitchSemitones = semi;
      pipe.lastSemi = semi;
    }
    if (Math.abs(pipe.syncedPos - position) > 4096) {
      pipe.soundTouch.clear();
      pipe.filter.sourcePosition = position;
      pipe.syncedPos = position;
    }
    return pipe;
  }

  public syncSeek(position: number) {
    this.position = position;
    for (const pipe of Object.values(this.pitchPipes)) {
      pipe.soundTouch.clear();
      pipe.filter.sourcePosition = position;
      pipe.syncedPos = position;
    }
  }

  public setChannels(channels: Record<string, ChannelState>) {
    this.channels = channels;
  }

  public getLevels(): Record<string, number> {
    return this.levels;
  }

  public extract(target: Float32Array, numFrames = 0, position = 0): number {
    this.position = position;
    if (position >= this.totalLength) {
      return 0;
    }

    const available = Math.min(numFrames, this.totalLength - position);
    const anySolo = Object.values(this.channels).some((ch) => ch.solo);

    if (this.scratch.length < available * 2) {
      this.scratch = new Float32Array(available * 2);
    }

    target.fill(0, 0, available * 2);

    for (let sIdx = 0; sIdx < this.stems.length; sIdx++) {
      const stem = this.stems[sIdx];
      const ch = this.channels[stem.name] ?? {
        volume: 1,
        pan: 0,
        muted: false,
        solo: false,
        pitchSemitones: 0,
      };

      const isActive = !ch.muted && (!anySolo || ch.solo);
      if (!isActive || ch.volume <= 0.001) {
        this.levels[stem.name] = 0;
        continue;
      }

      const panAngle = ((ch.pan + 1) * 0.5) * (Math.PI * 0.5);
      const gainL = ch.volume * Math.cos(panAngle) * 1.414;
      const gainR = ch.volume * Math.sin(panAngle) * 1.414;

      const semi = ch.pitchSemitones ?? 0;
      const stemAvail = Math.min(available, Math.max(0, stem.length - position));
      let peakSq = 0;

      if (semi !== 0 && stemAvail > 0) {
        const pipe = this._getOrCreatePipe(stem, semi, position);
        const got = pipe.filter.extract(this.scratch, stemAvail);
        pipe.syncedPos = position + stemAvail;
        for (let i = 0; i < got; i++) {
          const l = this.scratch[i * 2] * gainL;
          const r = this.scratch[i * 2 + 1] * gainR;
          target[i * 2] += l;
          target[i * 2 + 1] += r;
          const absMax = Math.max(Math.abs(l), Math.abs(r));
          if (absMax > peakSq) peakSq = absMax;
        }
      } else {
        const left = stem.left;
        const right = stem.right;
        for (let i = 0; i < stemAvail; i++) {
          const idx = position + i;
          const l = left[idx] * gainL;
          const r = right[idx] * gainR;
          target[i * 2] += l;
          target[i * 2 + 1] += r;
          const absMax = Math.max(Math.abs(l), Math.abs(r));
          if (absMax > peakSq) peakSq = absMax;
        }
      }

      this.levels[stem.name] = Math.min(1, peakSq);
    }

    if (this.metro.enabled && this.metro.baseBpm > 10) {
      const { sampleRate, baseBpm, beatOffset, beatsPerCycle, compasPattern } = this.metro;
      const beatDur = 60.0 / baseBpm;
      const clickLen = 0.032;
      const midAccent = compasPattern === 'bulerias' ? 7 : 6;

      for (let i = 0; i < available; i++) {
        const sampleTime = (position + i) / sampleRate;
        const rel = sampleTime - beatOffset;
        if (rel < 0) continue;

        const beatIdx = Math.floor(rel / beatDur);
        const timeInBeat = rel - beatIdx * beatDur;
        if (timeInBeat >= clickLen) continue;

        const pos = beatIdx % beatsPerCycle;
        let freq = 760;
        let amp = 0.14;
        if (beatsPerCycle === 12) {
          if (pos === 0) {
            freq = 1480;
            amp = 0.38;
          } else if (pos === 3 || pos === midAccent || pos === 8 || pos === 10) {
            freq = 1080;
            amp = 0.26;
          }
        } else if (beatsPerCycle === 6) {
          if (pos === 0) {
            freq = 1420;
            amp = 0.36;
          } else if (pos === 3) {
            freq = 1040;
            amp = 0.24;
          }
        } else if (pos === 0) {
          freq = 1420;
          amp = 0.36;
        }

        const clickVal =
          Math.sin(2 * Math.PI * freq * timeInBeat) *
          Math.exp(-timeInBeat * 135) *
          amp;
        target[i * 2] += clickVal;
        target[i * 2 + 1] += clickVal;
      }
    }

    for (let i = 0; i < available * 2; i++) {
      const sample = target[i];
      if (sample > 0.98 || sample < -0.98) {
        target[i] = Math.tanh(sample);
      }
    }

    return available;
  }
}

export interface MixerEngineCallbacks {
  onTimeUpdate?: (timeSec: number, levels: Record<string, number>) => void;
  onEnded?: () => void;
  onLoadProgress?: (loaded: number, total: number) => void;
}

const METER_BEATS: Record<RhythmType, number> = {
  '4/4': 4,
  '3/4': 3,
  '6/8': 6,
  '12/8': 12,
};

const BUFFER_SIZE = 4096;

export class MixerEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private soundTouch: SoundTouch | null = null;
  private filter: SimpleFilter | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private source: MultiStemBufferSource | null = null;
  private extractScratch = new Float32Array(BUFFER_SIZE * 2);

  private loadedStems: LoadedStem[] = [];
  private channels: Record<string, ChannelState> = {};
  private sampleRate = 44100;
  private duration = 0;
  private totalSamples = 0;
  private currentTime = 0;
  private directSamplePos = 0;
  private isPlaying = false;
  private tempo = 1.0;
  private usingSoundTouch = false;

  private anchorAudioTime = 0;
  private anchorCtxTime = 0;
  private lastUiNotifyMs = 0;

  private loopEnabled = false;
  private loopStart = 0;
  private loopEnd = 0;
  private metronomeEnabled = false;
  private baseBpm = 120;
  private beatOffset = 0;
  private beatsPerCycle = 4;
  private compasPattern: 'traditional' | 'bulerias' = 'traditional';

  private callbacks: MixerEngineCallbacks;

  constructor(callbacks: MixerEngineCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public async loadStems(
    stems: StemInfo[],
    initialChannels: Record<string, ChannelState>,
    baseBpm: number,
    beatOffset: number,
    rhythm: RhythmType = '4/4',
    preserveTimeSec = 0
  ): Promise<number> {
    const wasPlaying = this.isPlaying;
    this.dispose();

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    this.ctx = new AudioCtx({ latencyHint: 'playback' });
    this.sampleRate = this.ctx.sampleRate;
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 1.0;
    this.masterGain.connect(this.ctx.destination);

    this.channels = { ...initialChannels };
    this.baseBpm = baseBpm || 120;
    this.beatOffset = beatOffset || 0;
    this.beatsPerCycle = METER_BEATS[rhythm] ?? 4;

    let loadedCount = 0;
    const total = stems.length;
    this.callbacks.onLoadProgress?.(0, total);

    let offlineBlobs: Record<string, Blob> | undefined;
    const firstOfflineStem = stems.find((s) => s.url.startsWith('/offline/'));
    if (firstOfflineStem) {
      const parts = firstOfflineStem.url.split('/');
      if (parts[2]) {
        offlineBlobs = await getOfflineStemBlobs(parts[2]);
      }
    }

    const decoded: { name: string; audioBuf: AudioBuffer }[] = [];
    for (const stem of stems) {
      let arrayBuf: ArrayBuffer;
      if (stem.url.startsWith('/offline/')) {
        const blob = offlineBlobs?.[stem.name];
        if (!blob) {
          throw new Error(`Offline stem ${stem.label} missing from device storage`);
        }
        arrayBuf = await blob.arrayBuffer();
      } else if (stem.url.startsWith('native://')) {
        const fileSrc = Capacitor.convertFileSrc(stem.url.slice('native://'.length));
        const resp = await fetch(fileSrc);
        if (!resp.ok) {
          throw new Error(`Failed to read native stem ${stem.label}`);
        }
        arrayBuf = await resp.arrayBuffer();
      } else {
        const resp = await fetch(resolveApiUrl(stem.url));
        if (!resp.ok) {
          throw new Error(`Failed to fetch stem ${stem.label}`);
        }
        arrayBuf = await resp.arrayBuffer();
      }
      const audioBuf = await this.ctx!.decodeAudioData(arrayBuf);
      decoded.push({ name: stem.name, audioBuf });
      loadedCount += 1;
      this.callbacks.onLoadProgress?.(loadedCount, total);
    }

    this.loadedStems = decoded.map(({ name, audioBuf }) => {
      const left = audioBuf.getChannelData(0);
      const right =
        audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : left;
      return {
        name,
        left,
        right,
        length: audioBuf.length,
      };
    });

    this.totalSamples = this.loadedStems.reduce((m, s) => Math.max(m, s.length), 0);
    this.duration = this.totalSamples / this.sampleRate;
    this.currentTime = Math.max(0, Math.min(this.duration, preserveTimeSec));
    this.directSamplePos = Math.floor(this.currentTime * this.sampleRate);
    this.anchorAudioTime = this.currentTime;
    this.loopStart = 0;
    this.loopEnd = this.duration;

    this._buildPipeline();
    if (wasPlaying) {
      await this.play();
    }
    return this.duration;
  }

  private _computeLatencyCompensatedTime(): number {
    if (!this.ctx) return this.currentTime;
    const outLat =
      (this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0.025;

    if (!this.usingSoundTouch || !this.filter) {
      const audibleFrames = Math.max(0, this.directSamplePos - BUFFER_SIZE);
      return Math.max(0, Math.min(this.duration, audibleFrames / this.sampleRate - outLat));
    }

    const f = this.filter as unknown as {
      sourcePosition: number;
      inputBuffer?: { frameCount?: number };
      outputBuffer?: { frameCount?: number };
      outputBufferPosition?: number;
    };
    const inputBuffered = f.inputBuffer?.frameCount ?? 0;
    const outputBuffered = Math.max(
      0,
      (f.outputBuffer?.frameCount ?? 0) - (f.outputBufferPosition ?? 0)
    );
    const bufferedInputFrames =
      inputBuffered + (outputBuffered + BUFFER_SIZE) * this.tempo;
    const audibleFrames = Math.max(0, f.sourcePosition - bufferedInputFrames);
    return Math.max(
      0,
      Math.min(this.duration, audibleFrames / this.sampleRate - outLat * this.tempo)
    );
  }

  private _syncMetronomeToSource() {
    this.source?.setMetronomeConfig({
      enabled: this.metronomeEnabled,
      sampleRate: this.sampleRate,
      baseBpm: this.baseBpm,
      beatOffset: this.beatOffset,
      beatsPerCycle: this.beatsPerCycle,
      compasPattern: this.compasPattern,
    });
  }

  private _shouldUseSoundTouch(): boolean {
    if (Math.abs(this.tempo - 1.0) >= 0.002) return true;
    return this.source?.hasAnyPitchShift() ?? false;
  }

  private _buildPipeline() {
    if (!this.ctx || !this.masterGain || this.loadedStems.length === 0) return;

    if (this.scriptNode) {
      this.scriptNode.disconnect();
      this.scriptNode = null;
    }

    this.soundTouch = new SoundTouch();
    this.soundTouch.tempo = this.tempo;
    this.soundTouch.pitchSemitones = 0;

    this.source = new MultiStemBufferSource(this.loadedStems, this.channels);
    this._syncMetronomeToSource();

    this.filter = new SimpleFilter(this.source, this.soundTouch, () => {
      this._handleTrackEnd();
    });
    attachZeroGcFill(this.filter);

    const startPos = Math.floor(this.currentTime * this.sampleRate);
    this.directSamplePos = startPos;
    this.filter.sourcePosition = startPos;
    this.source.syncSeek(startPos);
    this.usingSoundTouch = this._shouldUseSoundTouch();

    const node = this.ctx.createScriptProcessor(BUFFER_SIZE, 0, 2);
    node.onaudioprocess = (event) => {
      const leftOut = event.outputBuffer.getChannelData(0);
      const rightOut = event.outputBuffer.getChannelData(1);
      if (!this.source || !this.filter) {
        leftOut.fill(0);
        rightOut.fill(0);
        return;
      }

      const needSoundTouch = this._shouldUseSoundTouch();
      if (needSoundTouch !== this.usingSoundTouch) {
        // Seamlessly hand off position when toggling between 1.0x direct and SoundTouch
        if (needSoundTouch) {
          this.soundTouch?.clear();
          this.filter.sourcePosition = this.directSamplePos;
          this.source.syncSeek(this.directSamplePos);
        } else {
          const curTime = this._computeLatencyCompensatedTime();
          this.directSamplePos = Math.floor(curTime * this.sampleRate);
          this.source.syncSeek(this.directSamplePos);
        }
        this.usingSoundTouch = needSoundTouch;
      }

      let frames = 0;
      if (this.usingSoundTouch) {
        frames = this.filter.extract(this.extractScratch, BUFFER_SIZE);
        if (frames === 0) {
          this._handleTrackEnd();
        }
      } else {
        frames = this.source.extract(
          this.extractScratch,
          BUFFER_SIZE,
          this.directSamplePos
        );
        this.directSamplePos += frames;
        if (frames === 0 || this.directSamplePos >= this.totalSamples) {
          this._handleTrackEnd();
        }
      }

      for (let i = 0; i < frames; i++) {
        leftOut[i] = this.extractScratch[i * 2];
        rightOut[i] = this.extractScratch[i * 2 + 1];
      }
      if (frames < BUFFER_SIZE) {
        leftOut.fill(0, frames);
        rightOut.fill(0, frames);
      }

      const audibleSec = this._computeLatencyCompensatedTime();
      this.currentTime = audibleSec;

      if (this.ctx && this.isPlaying) {
        const predicted =
          this.anchorAudioTime +
          (this.ctx.currentTime - this.anchorCtxTime) * this.tempo;
        if (Math.abs(audibleSec - predicted) > 0.09) {
          this.anchorAudioTime = audibleSec;
          this.anchorCtxTime = this.ctx.currentTime;
        }
      }

      if (
        this.isPlaying &&
        this.loopEnabled &&
        this.loopEnd > this.loopStart + 0.25 &&
        audibleSec >= this.loopEnd
      ) {
        this.seek(this.loopStart);
        return;
      }

      // Throttle React UI updates to ~10 Hz so DOM diffs never starve audio callbacks
      const nowMs = performance.now();
      if (nowMs - this.lastUiNotifyMs >= 95) {
        this.lastUiNotifyMs = nowMs;
        this.callbacks.onTimeUpdate?.(
          audibleSec,
          this.source ? { ...this.source.getLevels() } : {}
        );
      }
    };

    this.scriptNode = node;
  }

  private _handleTrackEnd() {
    if (this.loopEnabled && this.loopEnd > this.loopStart + 0.25) {
      this.seek(this.loopStart);
      return;
    }
    this.pause();
    this.seek(0);
    this.callbacks.onEnded?.();
  }

  public getAudibleTime(): number {
    if (!this.isPlaying || !this.ctx) {
      return this.currentTime;
    }
    const elapsed = Math.max(0, this.ctx.currentTime - this.anchorCtxTime);
    return Math.min(this.duration, this.anchorAudioTime + elapsed * this.tempo);
  }

  public async play() {
    if (!this.ctx || !this.scriptNode || !this.masterGain) return;
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (!this.isPlaying) {
      this.anchorAudioTime = this.currentTime;
      this.anchorCtxTime = this.ctx.currentTime;
      this.scriptNode.connect(this.masterGain);
      this.isPlaying = true;
    }
  }

  public pause() {
    if (!this.scriptNode) return;
    if (this.isPlaying) {
      this.currentTime = this.getAudibleTime();
      this.anchorAudioTime = this.currentTime;
      try {
        this.scriptNode.disconnect();
      } catch {
        // already disconnected
      }
      this.isPlaying = false;
      this.callbacks.onTimeUpdate?.(this.currentTime, {});
    }
  }

  public stop() {
    this.pause();
    this.seek(0);
  }

  public seek(timeSec: number) {
    const clamped = Math.max(0, Math.min(this.duration, timeSec));
    this.currentTime = clamped;
    this.anchorAudioTime = clamped;
    if (this.ctx) {
      this.anchorCtxTime = this.ctx.currentTime;
    }
    const pos = Math.floor(clamped * this.sampleRate);
    this.directSamplePos = pos;
    if (this.filter && this.soundTouch) {
      this.soundTouch.clear();
      this.filter.sourcePosition = pos;
    }
    this.source?.syncSeek(pos);
    this.callbacks.onTimeUpdate?.(
      clamped,
      this.isPlaying && this.source ? { ...this.source.getLevels() } : {}
    );
  }

  public setChannels(channels: Record<string, ChannelState>) {
    this.channels = channels;
    this.source?.setChannels(channels);
  }

  public setTempo(tempo: number) {
    const nextTempo = Math.max(0.4, Math.min(2.0, tempo));
    if (this.ctx && this.isPlaying) {
      this.anchorAudioTime = this.getAudibleTime();
      this.anchorCtxTime = this.ctx.currentTime;
    }
    this.tempo = nextTempo;
    if (this.soundTouch) {
      this.soundTouch.tempo = this.tempo;
    }
  }

  public setRhythm(rhythm: RhythmType, baseBpm?: number, beatOffset?: number) {
    this.beatsPerCycle = METER_BEATS[rhythm] ?? 4;
    if (baseBpm && baseBpm > 0) {
      this.baseBpm = baseBpm;
    }
    if (typeof beatOffset === 'number') {
      this.beatOffset = beatOffset;
    }
    this._syncMetronomeToSource();
  }

  public setBeatOffset(beatOffset: number) {
    this.beatOffset = Math.max(0, beatOffset);
    this._syncMetronomeToSource();
  }

  public setMetronome(enabled: boolean) {
    this.metronomeEnabled = enabled;
    this._syncMetronomeToSource();
  }

  public setCompasPattern(pattern: 'traditional' | 'bulerias') {
    this.compasPattern = pattern;
    this._syncMetronomeToSource();
  }

  public setLoop(enabled: boolean, startSec: number, endSec: number) {
    this.loopEnabled = enabled;
    this.loopStart = Math.max(0, startSec);
    this.loopEnd = Math.min(this.duration, endSec);
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  public getCurrentTime(): number {
    return this.currentTime;
  }

  public dispose() {
    this.pause();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.masterGain = null;
    this.soundTouch = null;
    this.filter = null;
    this.scriptNode = null;
    this.source = null;
    this.loadedStems = [];
  }
}
