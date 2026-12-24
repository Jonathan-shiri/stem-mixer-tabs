export function encodeWavBlob(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): Blob {
  const numFrames = Math.min(left.length, right.length);
  const dataBytes = numFrames * 4; // 2 channels * 16-bit
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 2, true); // stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let pos = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(pos, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    view.setInt16(pos + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    pos += 4;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

export function computeWaveformPeaks(
  left: Float32Array,
  right: Float32Array,
  numBuckets = 180
): number[] {
  const total = Math.min(left.length, right.length);
  if (total === 0) return new Array(numBuckets).fill(0);
  const bucketSize = Math.max(1, Math.floor(total / numBuckets));
  const peaks: number[] = [];
  let maxPeak = 1e-6;
  for (let i = 0; i < numBuckets; i++) {
    const start = i * bucketSize;
    const end = i === numBuckets - 1 ? total : Math.min(total, start + bucketSize);
    let pk = 0;
    for (let j = start; j < end; j++) {
      const m = (Math.abs(left[j]) + Math.abs(right[j])) * 0.5;
      if (m > pk) pk = m;
    }
    peaks.push(pk);
    if (pk > maxPeak) maxPeak = pk;
  }
  return peaks.map((p) => Number((p / maxPeak).toFixed(4)));
}
