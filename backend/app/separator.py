from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Callable, Optional, Tuple

import librosa
import numpy as np
import soundfile as sf
import torch
from demucs.apply import TensorChunk, apply_model
from demucs.pretrained import get_model
from scipy.signal import butter, sosfiltfilt

from .models import MixerMode, RhythmType, StemInfo

STEM_META: dict[str, tuple[str, str]] = {
    "vocals": ("Vocals", "#ec4899"),
    "guitar": ("Guitar", "#f59e0b"),
    "bass": ("Bass", "#8b5cf6"),
    "drums": ("Drums", "#06b6d4"),
    "piano": ("Keys / Piano", "#10b981"),
    "other": ("Other", "#64748b"),
}

FLAMENCO_STEM_META: dict[str, tuple[str, str]] = {
    "guitar": ("Guitarra (Guitar)", "#f59e0b"),
    "vocals": ("Cante (Singing)", "#ec4899"),
    "palmas": ("Palmas (Claps)", "#eab308"),
    "cajon": ("Cajón & Zapateado", "#06b6d4"),
    "bass": ("Bajo (Bass)", "#8b5cf6"),
    "jaleo": ("Jaleo / Accomp.", "#10b981"),
}

PREFERRED_ORDER = ["vocals", "guitar", "bass", "drums", "piano", "other"]
FLAMENCO_ORDER = ["guitar", "vocals", "palmas", "cajon", "bass", "jaleo"]

RHYTHM_LABELS: dict[str, str] = {
    "4/4": "4/4 (Common / Tangos / Rumba)",
    "3/4": "3/4 (Waltz / Fandangos)",
    "6/8": "6/8 (Compound / Sevillanas)",
    "12/8": "12/8 (Compás: Bulerías / Soleá)",
}

_CACHED_MODEL = None
_CPU_CONFIGURED = False


def _configure_torch_cpu() -> None:
    global _CPU_CONFIGURED
    if _CPU_CONFIGURED:
        return
    cpu_count = os.cpu_count() or 8
    torch.set_num_threads(max(4, min(8, cpu_count - 2)))
    torch.set_flush_denormal(True)
    _CPU_CONFIGURED = True


def _get_demucs_model():
    global _CACHED_MODEL
    _configure_torch_cpu()
    if _CACHED_MODEL is None:
        model = get_model("htdemucs_6s")
        model.cpu()
        model.eval()
        _CACHED_MODEL = model
    return _CACHED_MODEL


def compute_waveform_peaks(audio: np.ndarray, num_buckets: int = 180) -> list[float]:
    """Downsample stereo/mono audio array into normalized [0, 1] peak buckets."""
    mono = np.mean(np.abs(audio), axis=1) if audio.ndim == 2 else np.abs(audio)
    total = len(mono)
    if total == 0:
        return [0.0] * num_buckets
    bucket_size = max(1, total // num_buckets)
    peaks: list[float] = []
    for i in range(num_buckets):
        start = i * bucket_size
        end = total if i == num_buckets - 1 else min(total, start + bucket_size)
        if start >= total:
            peaks.append(0.0)
        else:
            peaks.append(float(np.max(mono[start:end])))
    max_peak = max(peaks) if peaks else 1.0
    if max_peak > 1e-6:
        peaks = [round(p / max_peak, 4) for p in peaks]
    return peaks


def _autocorr_score(values: np.ndarray, lag: int) -> float:
    if len(values) <= lag + 2:
        return 0.0
    v = values - np.mean(values)
    denom = float(np.sum(v * v))
    if denom < 1e-8:
        return 0.0
    num = float(np.sum(v[:-lag] * v[lag:]))
    return max(0.0, num / denom)


def _calibrate_bpm_for_rhythm(raw_bpm: float, rhythm: RhythmType) -> float:
    bpm = raw_bpm if raw_bpm > 10 else 120.0
    if rhythm == "12/8":
        while bpm < 115.0:
            bpm *= 2.0
        while bpm > 245.0:
            bpm *= 0.5
    elif rhythm == "6/8":
        while bpm < 105.0:
            bpm *= 2.0
        while bpm > 220.0:
            bpm *= 0.5
    elif rhythm == "3/4":
        while bpm < 65.0:
            bpm *= 2.0
        while bpm > 175.0:
            bpm *= 0.5
    else:  # 4/4
        while bpm < 68.0:
            bpm *= 2.0
        while bpm > 178.0:
            bpm *= 0.5
    return round(bpm, 1)


def _align_beat_offset(
    onset_env: np.ndarray,
    sr: int,
    hop: int,
    bpm: float,
    rhythm: RhythmType,
) -> Tuple[float, float]:
    """Refine BPM locally and find the phase offset (seconds) snapping beats onto real transients."""
    if len(onset_env) < 16 or bpm <= 10:
        return round(bpm, 1), 0.0

    fps = sr / hop
    max_t = len(onset_env) / fps

    # 1. Joint fine search over BPM (+/- 3.5 BPM) and phase offset [0, period)
    best_bpm = bpm
    best_phi = 0.0
    best_energy = -1.0
    for cand_bpm in np.linspace(max(20.0, bpm - 3.5), bpm + 3.5, 29):
        period_sec = 60.0 / float(cand_bpm)
        n_phases = 40
        for i in range(n_phases):
            phi = (i / n_phases) * period_sec
            times_k = np.arange(phi, max_t - 0.02, period_sec)
            if len(times_k) < 4:
                continue
            frames_k = np.clip(np.round(times_k * fps).astype(int), 0, len(onset_env) - 1)
            energy = float(np.mean(onset_env[frames_k]))
            if energy > best_energy:
                best_energy = energy
                best_bpm = float(cand_bpm)
                best_phi = phi

    # Ultra-fine phase pass at best_bpm
    period_sec = 60.0 / best_bpm
    best_fine_phi = best_phi
    best_fine_e = -1.0
    for i in range(100):
        phi = (i / 100) * period_sec
        times_k = np.arange(phi, max_t - 0.02, period_sec)
        frames_k = np.clip(np.round(times_k * fps).astype(int), 0, len(onset_env) - 1)
        energy = float(np.mean(onset_env[frames_k]))
        if energy > best_fine_e:
            best_fine_e = energy
            best_fine_phi = phi
    best_phi = best_fine_phi

    # 2. Align bar/compás downbeat shift within the cycle
    cycle_len = {"4/4": 4, "3/4": 3, "6/8": 6, "12/8": 12}[rhythm]
    grid_times = np.arange(best_phi, max_t - 0.02, period_sec)
    grid_frames = np.clip(np.round(grid_times * fps).astype(int), 0, len(onset_env) - 1)
    beat_vals = onset_env[grid_frames]

    if rhythm == "12/8":
        tmpl = np.array(
            [1.0, 0.15, 0.15, 0.9, 0.15, 0.15, 0.85, 0.15, 0.8, 0.15, 0.8, 0.15],
            dtype=np.float32,
        )
    elif rhythm == "6/8":
        tmpl = np.array([1.0, 0.2, 0.2, 0.75, 0.2, 0.2], dtype=np.float32)
    elif rhythm == "3/4":
        tmpl = np.array([1.0, 0.25, 0.25], dtype=np.float32)
    else:
        tmpl = np.array([1.0, 0.25, 0.55, 0.25], dtype=np.float32)

    best_shift = 0
    best_corr = -1e9
    if len(beat_vals) >= cycle_len:
        for shift in range(cycle_len):
            shifted = beat_vals[shift:]
            if len(shifted) < cycle_len:
                continue
            tiled = np.resize(tmpl, len(shifted))
            score = float(np.dot(shifted, tiled)) / max(1, len(shifted))
            if score > best_corr:
                best_corr = score
                best_shift = shift

    aligned = best_phi + best_shift * period_sec
    return round(best_bpm, 1), round(float(aligned % (cycle_len * period_sec)), 3)


def detect_rhythm_and_bpm(
    wav_path: Path,
    mode: MixerMode = "generic",
    forced_rhythm: str = "auto",
) -> Tuple[float, float, float, RhythmType, str]:
    """Detect rhythm meter (4/4, 3/4, 6/8, 12/8 Compás) and rhythm-accurate BPM."""
    y, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    mono = np.mean(y, axis=1)
    # Fallback to input.wav if isolated drums stem is nearly silent (e.g. solo guitar)
    if len(mono) == 0 or float(np.max(np.abs(mono))) < 0.02:
        fallback = wav_path.parent.parent / "input.wav"
        if fallback.exists():
            y, sr = sf.read(str(fallback), dtype="float32", always_2d=True)
            mono = np.mean(y, axis=1)
    if len(mono) == 0:
        rhythm: RhythmType = "12/8" if mode == "flamenco" else "4/4"
        return 120.0, 120.0, 0.0, rhythm, RHYTHM_LABELS[rhythm]

    max_samples = int(sr * 90)
    if len(mono) > max_samples:
        mono = mono[:max_samples]

    hop = 512
    onset_env = librosa.onset.onset_strength(y=mono, sr=sr, hop_length=hop)
    tempo, beat_frames = librosa.beat.beat_track(
        onset_envelope=onset_env, sr=sr, hop_length=hop, units="frames"
    )
    raw_bpm = float(np.atleast_1d(tempo)[0]) if tempo is not None else 120.0
    if raw_bpm <= 0 or np.isnan(raw_bpm):
        raw_bpm = 120.0

    if forced_rhythm in ("4/4", "3/4", "6/8", "12/8"):
        chosen: RhythmType = forced_rhythm  # type: ignore[assignment]
    else:
        # Score beat-level onset periodicity for meter classification
        if len(beat_frames) >= 16:
            beat_energies = np.array(
                [
                    float(
                        np.max(
                            onset_env[max(0, bf - 1) : min(len(onset_env), bf + 2)]
                        )
                    )
                    for bf in beat_frames
                ],
                dtype=np.float32,
            )
            s3 = _autocorr_score(beat_energies, 3)
            s4 = _autocorr_score(beat_energies, 4)
            s6 = _autocorr_score(beat_energies, 6)
            s8 = _autocorr_score(beat_energies, 8)
            s12 = _autocorr_score(beat_energies, 12)

            # Flamenco 12-beat compás accent template: 12(0), 3, 6, 8, 10
            compas_template = np.array(
                [1.0, 0.15, 0.15, 0.9, 0.15, 0.15, 0.85, 0.15, 0.8, 0.15, 0.8, 0.15],
                dtype=np.float32,
            )
            best_compas = 0.0
            if len(beat_energies) >= 24:
                for shift in range(12):
                    tiled = np.resize(np.roll(compas_template, shift), len(beat_energies))
                    c = float(np.corrcoef(beat_energies, tiled)[0, 1])
                    if not np.isnan(c):
                        best_compas = max(best_compas, c)

            scores: dict[RhythmType, float] = {
                "4/4": s4 * 0.65 + s8 * 0.45 + (0.08 if mode == "generic" else 0.0),
                "3/4": s3 * 0.95,
                "6/8": s6 * 0.75 + s3 * 0.35 + (0.04 if raw_bpm > 130 else 0.0),
                "12/8": s12 * 0.6 + best_compas * 0.65 + (0.12 if mode == "flamenco" else -0.05),
            }
            chosen = max(scores.items(), key=lambda item: item[1])[0]
        else:
            chosen = "12/8" if mode == "flamenco" else "4/4"

    calibrated_bpm = _calibrate_bpm_for_rhythm(raw_bpm, chosen)
    calibrated_bpm, offset = _align_beat_offset(onset_env, sr, hop, calibrated_bpm, chosen)
    return calibrated_bpm, round(raw_bpm, 1), offset, chosen, RHYTHM_LABELS[chosen]


def _apply_model_chunked(
    model,
    mix: torch.Tensor,
    overlap: float = 0.12,
    progress_cb: Optional[Callable[[str, int], None]] = None,
) -> torch.Tensor:
    """Run Demucs split inference with overlap-add and live per-chunk progress."""
    batch, channels, length = mix.shape
    segment = float(getattr(model, "segment", 7.8) or 7.8)
    segment_length = int(model.samplerate * segment)
    stride = max(1, int((1.0 - overlap) * segment_length))

    out = torch.zeros(batch, len(model.sources), channels, length, device="cpu")
    sum_weight = torch.zeros(length, device="cpu")

    half = segment_length // 2
    weight = torch.cat(
        [
            torch.arange(1, half + 1, device="cpu", dtype=torch.float32),
            torch.arange(segment_length - half, 0, -1, device="cpu", dtype=torch.float32),
        ]
    )
    weight = weight / weight.max()

    offsets = list(range(0, length, stride))
    total_chunks = max(1, len(offsets))

    with torch.inference_mode():
        for idx, offset in enumerate(offsets):
            chunk = TensorChunk(mix, offset, segment_length)
            chunk_out = apply_model(
                model,
                chunk,
                device="cpu",
                shifts=0,
                split=False,
                overlap=overlap,
                progress=False,
            )
            chunk_len = chunk_out.shape[-1]
            w = weight[:chunk_len]
            out[..., offset : offset + chunk_len] += w * chunk_out
            sum_weight[offset : offset + chunk_len] += w

            if progress_cb:
                pct = 38 + int(((idx + 1) / total_chunks) * 44)
                progress_cb(
                    f"AI separating stems ({idx + 1}/{total_chunks} segments)...",
                    min(82, pct),
                )

    out /= sum_weight.clamp(min=1e-6)
    return out


def _sos_filter(audio: np.ndarray, sr: int, cutoff_hz: float, btype: str) -> np.ndarray:
    nyq = 0.5 * sr
    norm = min(0.95, max(0.01, cutoff_hz / nyq))
    sos = butter(4, norm, btype=btype, output="sos")
    out = np.zeros_like(audio)
    for ch in range(audio.shape[1]):
        out[:, ch] = sosfiltfilt(sos, audio[:, ch]).astype(np.float32)
    return out


def ensure_flamenco_stems(job_dir: Path, job_id: str) -> list[StemInfo]:
    """Create or load Flamenco Mode stems (Guitarra, Cante, Palmas, Cajón, Bajo, Jaleo)."""
    stems_dir = job_dir / "stems"
    if not stems_dir.exists():
        raise FileNotFoundError("Base separated stems do not exist yet.")

    palmas_wav = stems_dir / "palmas.wav"
    cajon_wav = stems_dir / "cajon.wav"
    jaleo_wav = stems_dir / "jaleo.wav"

    if not (palmas_wav.exists() and cajon_wav.exists() and jaleo_wav.exists()):
        drums_path = stems_dir / "drums.wav"
        other_path = stems_dir / "other.wav"
        piano_path = stems_dir / "piano.wav"

        drums_np, sr = sf.read(str(drums_path), dtype="float32", always_2d=True)
        other_np, _ = sf.read(str(other_path), dtype="float32", always_2d=True)
        piano_np, _ = sf.read(str(piano_path), dtype="float32", always_2d=True)

        # Split drums at ~1150 Hz: upper impulsive claps -> Palmas, lower body -> Cajón
        drums_high = _sos_filter(drums_np, sr, 1150.0, "highpass")
        drums_low = drums_np - drums_high

        # Extract sharp percussive high-frequency handclaps from 'other' (above 1350 Hz)
        other_high = _sos_filter(other_np, sr, 1350.0, "highpass")
        other_perc_high = np.zeros_like(other_high)
        for ch in range(other_high.shape[1]):
            _, perc = librosa.effects.hpss(other_high[:, ch], margin=2.2)
            other_perc_high[:, ch] = perc.astype(np.float32)

        palmas_np = np.clip(drums_high + other_perc_high * 0.75, -1.0, 1.0)
        cajon_np = np.clip(drums_low, -1.0, 1.0)
        jaleo_np = np.clip(piano_np + (other_np - other_perc_high * 0.75), -1.0, 1.0)

        sf.write(str(palmas_wav), palmas_np, sr, subtype="PCM_16")
        sf.write(str(cajon_wav), cajon_np, sr, subtype="PCM_16")
        sf.write(str(jaleo_wav), jaleo_np, sr, subtype="PCM_16")

    flamenco_list: list[StemInfo] = []
    for name in FLAMENCO_ORDER:
        wav_file = stems_dir / f"{name}.wav"
        if not wav_file.exists():
            continue
        audio_np, _ = sf.read(str(wav_file), dtype="float32", always_2d=True)
        label, color = FLAMENCO_STEM_META[name]
        flamenco_list.append(
            StemInfo(
                name=name,
                label=label,
                color=color,
                url=f"/api/jobs/{job_id}/stems/{name}.wav",
                peaks=compute_waveform_peaks(audio_np),
            )
        )
    return flamenco_list


def separate_stems(
    input_wav: Path,
    job_dir: Path,
    job_id: str,
    mode: MixerMode = "generic",
    progress_cb: Optional[Callable[[str, int], None]] = None,
) -> Tuple[list[StemInfo], list[StemInfo], float, float, float, RhythmType, str]:
    """Run optimized Demucs 6-stem separation, Flamenco stem extraction, and rhythm/BPM analysis."""
    stems_dir = job_dir / "stems"
    stems_dir.mkdir(parents=True, exist_ok=True)
    meta_file = job_dir / "analysis.json"

    if progress_cb:
        progress_cb("Loading optimized Demucs 6-stem AI model...", 30)

    model = _get_demucs_model()
    target_sr = model.samplerate

    wav_np, sr = sf.read(str(input_wav), dtype="float32", always_2d=True)
    if wav_np.shape[1] == 1:
        wav_np = np.repeat(wav_np, 2, axis=1)
    elif wav_np.shape[1] > 2:
        wav_np = wav_np[:, :2]

    if sr != target_sr:
        if progress_cb:
            progress_cb(f"Resampling audio from {sr} Hz to {target_sr} Hz...", 34)
        resampled_ch = [
            librosa.resample(wav_np[:, ch], orig_sr=sr, target_sr=target_sr)
            for ch in range(2)
        ]
        wav_np = np.stack(resampled_ch, axis=1).astype(np.float32)

    duration = float(len(wav_np) / target_sr)

    mix = torch.from_numpy(wav_np.T).float()
    ref = mix.mean(0)
    ref_mean = ref.mean()
    ref_std = ref.std().clamp(min=1e-5)
    normalized = (mix - ref_mean) / ref_std

    if progress_cb:
        progress_cb("Running optimized multi-thread stem separation...", 38)

    sources = _apply_model_chunked(
        model, normalized.unsqueeze(0), overlap=0.12, progress_cb=progress_cb
    )[0]
    sources = sources * ref_std + ref_mean

    if progress_cb:
        progress_cb("Saving isolated stem tracks & waveform peaks...", 84)

    stem_map: dict[str, StemInfo] = {}
    for idx, source_name in enumerate(model.sources):
        stem_tensor = sources[idx].clamp(-1.0, 1.0)
        stem_np = stem_tensor.cpu().numpy().T
        out_path = stems_dir / f"{source_name}.wav"
        sf.write(str(out_path), stem_np, target_sr, subtype="PCM_16")

        label, color = STEM_META.get(source_name, (source_name.title(), "#94a3b8"))
        peaks = compute_waveform_peaks(stem_np)
        stem_map[source_name] = StemInfo(
            name=source_name,
            label=label,
            color=color,
            url=f"/api/jobs/{job_id}/stems/{source_name}.wav",
            peaks=peaks,
        )

    ordered_stems = [stem_map[name] for name in PREFERRED_ORDER if name in stem_map]
    for name, info in stem_map.items():
        if name not in PREFERRED_ORDER:
            ordered_stems.append(info)

    if progress_cb:
        progress_cb("Extracting Flamenco Palmas & Cajón stems...", 90)
    flamenco_stems = ensure_flamenco_stems(job_dir, job_id)

    if progress_cb:
        progress_cb("Detecting rhythm meter & accurate BPM...", 95)

    bpm_source = stems_dir / "drums.wav"
    if not bpm_source.exists():
        bpm_source = input_wav
    bpm, raw_bpm, beat_offset, rhythm, rhythm_label = detect_rhythm_and_bpm(
        bpm_source, mode=mode, forced_rhythm="auto"
    )

    meta_payload = {
        "bpm": bpm,
        "raw_bpm": raw_bpm,
        "beat_offset": beat_offset,
        "rhythm": rhythm,
        "rhythm_label": rhythm_label,
        "duration": round(duration, 3),
        "stems": [s.model_dump() for s in ordered_stems],
        "flamenco_stems": [s.model_dump() for s in flamenco_stems],
    }
    meta_file.write_text(json.dumps(meta_payload, indent=2), encoding="utf-8")

    return ordered_stems, flamenco_stems, bpm, raw_bpm, beat_offset, round(duration, 3), rhythm, rhythm_label
