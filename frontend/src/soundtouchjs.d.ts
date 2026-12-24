declare module 'soundtouchjs' {
  export interface FilterSource {
    position: number;
    extract(target: Float32Array, numFrames: number, position: number): number;
  }

  export class SoundTouch {
    rate: number;
    tempo: number;
    pitch: number;
    pitchSemitones: number;
    clear(): void;
  }

  export class SimpleFilter {
    sourcePosition: number;
    constructor(source: FilterSource, pipe: SoundTouch, callback?: () => void);
    extract(target: Float32Array, numFrames: number): number;
    clear(): void;
  }

  export function getWebAudioNode(
    context: AudioContext,
    filter: SimpleFilter,
    sourcePositionCallback?: (sourcePosition: number) => void,
    bufferSize?: number
  ): ScriptProcessorNode;
}
