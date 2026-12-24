from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Dict, Optional

import librosa
import numpy as np
import soundfile as sf

from .audio_source import ensure_ffmpeg_on_path


def _build_atempo_filter(speed_ratio: float) -> str:
    """Build chained FFmpeg atempo filters (each stage supports 0.5..2.0)."""
    ratio = max(0.25, min(4.0, speed_ratio))
    stages: list[str] = []
    while ratio < 0.5:
        stages.append("atempo=0.5")
        ratio /= 0.5
    while ratio > 2.0:
        stages.append("atempo=2.0")
        ratio /= 2.0
    stages.append(f"atempo={ratio:.5f}")
    return ",".join(stages)


def export_custom_mix(
    job_dir: Path,
    gains: Dict[str, float],
    speed_ratio: float = 1.0,
    output_format: str = "wav",
    pitch_semitones: Optional[Dict[str, int]] = None,
) -> Path:
    """Render a custom multi-stem mix with per-stem gains, per-stem pitch, and tempo."""
    stems_dir = job_dir / "stems"
    mix: np.ndarray | None = None
    sample_rate = 44100
    pitch_map = pitch_semitones or {}

    for stem_name, gain_val in gains.items():
        gain = float(gain_val)
        if gain <= 0.001:
            continue
        stem_file = stems_dir / f"{stem_name}.wav"
        if not stem_file.exists():
            continue
        audio, sr = sf.read(str(stem_file), dtype="float32", always_2d=True)
        sample_rate = sr

        semi = int(pitch_map.get(stem_name, 0) or 0)
        if semi != 0:
            shifted_cols = [
                librosa.effects.pitch_shift(
                    audio[:, ch], sr=sr, n_steps=float(semi)
                ).astype(np.float32)
                for ch in range(audio.shape[1])
            ]
            audio = np.stack(shifted_cols, axis=1)

        scaled = audio * gain
        if mix is None:
            mix = scaled
        else:
            min_len = min(len(mix), len(scaled))
            mix = mix[:min_len] + scaled[:min_len]

    if mix is None:
        raise ValueError("All stems are muted; enable at least one stem to export.")

    peak = float(np.max(np.abs(mix)))
    if peak > 0.98:
        mix = mix * (0.98 / peak)

    raw_mix = job_dir / "export_raw.wav"
    sf.write(str(raw_mix), mix, sample_rate, subtype="PCM_16")

    ext = "mp3" if output_format == "mp3" else "wav"
    out_path = job_dir / f"custom_mix.{ext}"

    if abs(speed_ratio - 1.0) < 0.005 and ext == "wav":
        raw_mix.replace(out_path)
        return out_path

    ffmpeg_exe = ensure_ffmpeg_on_path()
    cmd = [ffmpeg_exe, "-y", "-i", str(raw_mix)]
    if abs(speed_ratio - 1.0) >= 0.005:
        cmd.extend(["-filter:a", _build_atempo_filter(speed_ratio)])
    if ext == "mp3":
        cmd.extend(["-b:a", "320k"])
    cmd.append(str(out_path))

    proc = subprocess.run(
        cmd, capture_output=True, encoding="utf-8", errors="replace", check=False
    )
    raw_mix.unlink(missing_ok=True)
    if proc.returncode != 0 or not out_path.exists():
        raise RuntimeError(f"Mix export failed: {proc.stderr[-400:]}")
    return out_path
