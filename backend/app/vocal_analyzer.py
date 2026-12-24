from __future__ import annotations

from collections import Counter
from pathlib import Path
from typing import Optional

import librosa
import numpy as np
import pretty_midi
import soundfile as sf

from .models import (
    MixerMode,
    RhythmType,
    VocalAnalysisResponse,
    VocalContourPoint,
    VocalNote,
)
from .tab_generator import RHYTHM_BEATS, _analyze_scale_and_cadence, midi_to_note_name


def _hz_to_midi_float(hz: float) -> float:
    return float(69.0 + 12.0 * np.log2(max(1e-3, hz) / 440.0))


def analyze_vocals(
    job_id: str,
    job_dir: Path,
    bpm: float,
    beat_offset: float,
    mode: MixerMode = "generic",
    sensitivity: float = 0.5,
    rhythm: RhythmType = "4/4",
) -> VocalAnalysisResponse:
    """Estimate sung notes, continuous pitch contour, range, and scale from vocals.wav."""
    vocals_wav = job_dir / "stems" / "vocals.wav"
    if not vocals_wav.exists():
        vocals_wav = job_dir / "input.wav"
    if not vocals_wav.exists():
        raise FileNotFoundError("No vocal stem available for singing pitch analysis.")

    y_stereo, orig_sr = sf.read(str(vocals_wav), dtype="float32", always_2d=True)
    mono = np.mean(y_stereo, axis=1)

    target_sr = 16000
    if orig_sr != target_sr and len(mono) > 0:
        mono = librosa.resample(mono, orig_sr=orig_sr, target_sr=target_sr)

    safe_bpm = bpm if bpm > 20 else 120.0
    beats_per_bar = RHYTHM_BEATS.get(rhythm, 4)
    bar_sec = (60.0 / safe_bpm) * beats_per_bar

    if len(mono) < target_sr * 0.25 or float(np.max(np.abs(mono))) < 1e-4:
        return VocalAnalysisResponse(
            job_id=job_id,
            mode=mode,
            bpm=safe_bpm,
            time_signature=rhythm,
            lowest_note=None,
            highest_note=None,
            dominant_notes=[],
            detected_scale="No singing detected",
            note_count=0,
            notes=[],
            contour=[],
        )

    hop = 512
    frame_len = 1536
    f0, voiced_flag, voiced_probs = librosa.pyin(
        mono,
        fmin=float(librosa.note_to_hz("C2")),
        fmax=float(librosa.note_to_hz("C6")),
        sr=target_sr,
        frame_length=frame_len,
        hop_length=hop,
    )
    times = librosa.frames_to_time(np.arange(len(f0)), sr=target_sr, hop_length=hop)

    rms = librosa.feature.rms(y=mono, frame_length=frame_len, hop_length=hop)[0]
    rms_peak = float(np.percentile(rms, 98)) if len(rms) > 0 else 1.0
    # Sensitivity controls how soft a vocal phrase can be while still being tracked
    min_rms = max(0.002, rms_peak * (0.16 - sensitivity * 0.12))
    min_prob = max(0.15, 0.55 - sensitivity * 0.35)

    voiced_mask = (
        voiced_flag
        & np.isfinite(f0)
        & (voiced_probs >= min_prob)
        & (rms[: len(f0)] >= min_rms)
    )

    # Build lightweight ~10 Hz pitch contour for live UI plotting
    contour: list[VocalContourPoint] = []
    stride = 3  # ~96ms per sample at 16kHz / hop=512
    for idx in range(0, len(f0), stride):
        t_val = round(float(times[idx]), 2)
        if voiced_mask[idx]:
            hz_val = float(f0[idx])
            midi_f = _hz_to_midi_float(hz_val)
            midi_int = int(round(midi_f))
            cents = int(round((midi_f - midi_int) * 100))
            contour.append(
                VocalContourPoint(
                    time=t_val,
                    hz=round(hz_val, 1),
                    midi=round(midi_f, 2),
                    note_name=midi_to_note_name(midi_int),
                    cents=cents,
                )
            )
        else:
            contour.append(VocalContourPoint(time=t_val))

    # Segment voiced frames into discrete sung notes (handles vibrato & melisma)
    notes: list[VocalNote] = []
    midi_floats = np.where(
        voiced_mask,
        69.0 + 12.0 * np.log2(np.maximum(1.0, np.nan_to_num(f0, nan=440.0)) / 440.0),
        np.nan,
    )

    frame_dur = hop / target_sr
    seg_indices: list[int] = []

    def flush_segment(idxs: list[int]) -> None:
        if not idxs:
            return
        start_t = float(times[idxs[0]])
        end_t = float(times[idxs[-1]]) + frame_dur
        dur = end_t - start_t
        if dur < 0.065:
            return
        seg_midis = midi_floats[idxs]
        seg_hz = f0[idxs]
        med_midi_f = float(np.median(seg_midis))
        midi_int = int(round(med_midi_f))
        if midi_int < 36 or midi_int > 88:
            return
        cents_off = int(round((med_midi_f - midi_int) * 100))
        vib_cents = int(round(float(np.std(seg_midis)) * 100))
        avg_hz = float(np.median(seg_hz))
        conf = float(np.mean(voiced_probs[idxs]))

        rel_t = max(0.0, start_t - beat_offset)
        measure_idx = int(rel_t // bar_sec) + 1
        notes.append(
            VocalNote(
                time=round(start_t, 3),
                end_time=round(end_t, 3),
                duration=round(dur, 3),
                measure=measure_idx,
                midi=midi_int,
                note_name=midi_to_note_name(midi_int),
                avg_hz=round(avg_hz, 1),
                cents_offset=cents_off,
                vibrato_cents=vib_cents,
                confidence=round(min(1.0, conf), 2),
            )
        )

    for idx in range(len(f0)):
        if not voiced_mask[idx]:
            flush_segment(seg_indices)
            seg_indices = []
            continue
        if not seg_indices:
            seg_indices = [idx]
            continue
        anchor_midi = float(np.median(midi_floats[seg_indices]))
        if abs(float(midi_floats[idx]) - anchor_midi) <= 0.65:
            seg_indices.append(idx)
        else:
            flush_segment(seg_indices)
            seg_indices = [idx]
    flush_segment(seg_indices)

    if not notes:
        return VocalAnalysisResponse(
            job_id=job_id,
            mode=mode,
            bpm=safe_bpm,
            time_signature=rhythm,
            lowest_note=None,
            highest_note=None,
            dominant_notes=[],
            detected_scale="No singing notes detected",
            note_count=0,
            notes=[],
            contour=contour,
        )

    # Compute vocal range, dominant notes, and singing scale
    min_note = min(notes, key=lambda n: n.midi)
    max_note = max(notes, key=lambda n: n.midi)

    dur_by_note: Counter[str] = Counter()
    pc_vec = np.zeros(12, dtype=np.float32)
    for n in notes:
        dur_by_note[n.note_name] += n.duration
        pc_vec[n.midi % 12] += n.duration

    dominant_notes = [name for name, _ in dur_by_note.most_common(6)]
    detected_scale, _ = _analyze_scale_and_cadence(pc_vec, [], mode)

    # Save downloadable MIDI melody
    pm = pretty_midi.PrettyMIDI(initial_tempo=safe_bpm)
    voice_inst = pretty_midi.Instrument(program=52, name="Vocal Melody")
    for n in notes:
        vel = max(40, min(120, int(round(n.confidence * 110))))
        voice_inst.notes.append(
            pretty_midi.Note(
                velocity=vel,
                pitch=n.midi,
                start=n.time,
                end=max(n.time + 0.06, n.end_time),
            )
        )
    pm.instruments.append(voice_inst)
    pm.write(str(job_dir / "vocal_melody.mid"))

    resp = VocalAnalysisResponse(
        job_id=job_id,
        mode=mode,
        bpm=safe_bpm,
        time_signature=rhythm,
        lowest_note=min_note.note_name,
        highest_note=max_note.note_name,
        dominant_notes=dominant_notes,
        detected_scale=detected_scale,
        note_count=len(notes),
        notes=notes,
        contour=contour,
    )

    out_json = job_dir / f"vocal_analysis_{mode}.json"
    out_json.write_text(resp.model_dump_json(indent=2), encoding="utf-8")
    return resp
