from __future__ import annotations

import math
from pathlib import Path
from typing import Literal, Optional

import librosa
import numpy as np
import pretty_midi
import soundfile as sf

from .models import GuitarTabResponse, MixerMode, RhythmType, TabMeasure, TabNote

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT_FRIENDLY = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]

# String 1 (high e) to String 6 (low E / D)
TUNINGS: dict[str, tuple[str, list[int], list[str]]] = {
    "standard": (
        "Standard (E A D G B e)",
        [64, 59, 55, 50, 45, 40],
        ["e", "B", "G", "D", "A", "E"],
    ),
    "drop_d": (
        "Drop D (D A D G B e)",
        [64, 59, 55, 50, 45, 38],
        ["e", "B", "G", "D", "A", "D"],
    ),
}

RHYTHM_BEATS: dict[str, int] = {
    "4/4": 4,
    "3/4": 3,
    "6/8": 6,
    "12/8": 12,
}

FLAMENCO_PALO_POSITIONS: dict[int, str] = {
    4: "Por Arriba (E)",
    9: "Por Medio (A)",
    6: "Por Taranta (F#)",
    11: "Por Granaína (B)",
    1: "Por Minera (C#)",
}

CHORD_TEMPLATES: list[tuple[str, list[int]]] = [
    ("", [0, 4, 7]),
    ("m", [0, 3, 7]),
    ("7", [0, 4, 7, 10]),
    ("m7", [0, 3, 7, 10]),
    ("maj7", [0, 4, 7, 11]),
    ("sus4", [0, 5, 7]),
    ("dim", [0, 3, 6]),
]

MAX_FRET = 22


def midi_to_note_name(midi: int) -> str:
    octave = (midi // 12) - 1
    return f"{NOTE_NAMES[midi % 12]}{octave}"


def _candidate_positions(midi: int, open_midis: list[int]) -> list[tuple[int, int]]:
    candidates: list[tuple[int, int]] = []
    for s_idx, open_midi in enumerate(open_midis):
        fret = midi - open_midi
        if 0 <= fret <= MAX_FRET:
            candidates.append((s_idx, fret))
    return candidates


def _assign_chord_voicings(
    pitches: list[int],
    open_midis: list[int],
    prev_hand_pos: float,
) -> tuple[list[tuple[int, int, int]], float]:
    """Find ergonomic (midi, string_1_based, fret) voicing for simultaneous notes."""
    pitches = sorted(set(pitches), reverse=True)[:6]
    per_note_cands = [(p, _candidate_positions(p, open_midis)) for p in pitches]
    per_note_cands = [(p, c) for p, c in per_note_cands if c]
    if not per_note_cands:
        return [], prev_hand_pos

    best_score = float("inf")
    best_assign: list[tuple[int, int, int]] = []

    def backtrack(
        idx: int,
        used_strings: set[int],
        fretted: list[int],
        current: list[tuple[int, int, int]],
    ) -> None:
        nonlocal best_score, best_assign
        if idx == len(per_note_cands):
            if not current:
                return
            span = (max(fretted) - min(fretted)) if len(fretted) >= 2 else 0
            if span > 5:
                return
            hand_center = sum(fretted) / len(fretted) if fretted else prev_hand_pos
            move_cost = abs(hand_center - prev_hand_pos) * 1.4
            high_fret_cost = sum(max(0, f - 12) * 0.6 for f in fretted)
            open_bonus = -0.35 * sum(1 for _, _, f in current if f == 0)
            stretch_cost = span * 0.75
            score = move_cost + high_fret_cost + stretch_cost + open_bonus
            if score < best_score:
                best_score = score
                best_assign = list(current)
            return

        midi_val, cands = per_note_cands[idx]
        for s_idx, fret in cands:
            if s_idx in used_strings:
                continue
            next_fretted = fretted + ([fret] if fret > 0 else [])
            if len(next_fretted) >= 2 and (max(next_fretted) - min(next_fretted)) > 5:
                continue
            used_strings.add(s_idx)
            current.append((midi_val, s_idx + 1, fret))
            backtrack(idx + 1, used_strings, next_fretted, current)
            current.pop()
            used_strings.remove(s_idx)

    backtrack(0, set(), [], [])

    if not best_assign:
        used: set[int] = set()
        for midi_val, cands in per_note_cands:
            available = [c for c in cands if c[0] not in used]
            if not available:
                continue
            chosen = min(
                available,
                key=lambda c: (0 if c[1] == 0 else abs(c[1] - prev_hand_pos)),
            )
            used.add(chosen[0])
            best_assign.append((midi_val, chosen[0] + 1, chosen[1]))

    fretted_vals = [f for _, _, f in best_assign if f > 0]
    new_hand_pos = (
        sum(fretted_vals) / len(fretted_vals) if fretted_vals else prev_hand_pos
    )
    return best_assign, new_hand_pos


def _compute_guitar_chroma(job_dir: Path, guitar_wav: Path) -> tuple[np.ndarray, int, int]:
    """Compute a 12-bin CQT chromagram blending guitar (and subtle bass root support)."""
    y, sr = sf.read(str(guitar_wav), dtype="float32", always_2d=True)
    mono = np.mean(y, axis=1)
    bass_wav = job_dir / "stems" / "bass.wav"
    if bass_wav.exists() and guitar_wav.name == "guitar.wav":
        yb, srb = sf.read(str(bass_wav), dtype="float32", always_2d=True)
        if srb == sr:
            bass_mono = np.mean(yb, axis=1)
            n = min(len(mono), len(bass_mono))
            mono = mono[:n] + 0.28 * bass_mono[:n]
    hop = 512
    if len(mono) < sr * 0.25:
        return np.zeros((12, 1), dtype=np.float32), sr, hop
    chroma = librosa.feature.chroma_cqt(y=mono, sr=sr, hop_length=hop)
    return chroma, sr, hop


def _match_chord(pc_vec: np.ndarray, mode: MixerMode) -> Optional[str]:
    norm = float(np.linalg.norm(pc_vec))
    if norm < 1e-5:
        return None
    v = pc_vec / norm

    templates = list(CHORD_TEMPLATES)
    if mode == "flamenco":
        templates.append(("7b9", [0, 4, 7, 10, 1]))

    best_score = -1.0
    best_name: Optional[str] = None
    for root in range(12):
        for suffix, intervals in templates:
            tmpl = np.zeros(12, dtype=np.float32)
            for idx, interval in enumerate(intervals):
                tmpl[(root + interval) % 12] = 1.2 if idx == 0 else (0.95 if idx < 3 else 0.72)
            # Mild penalty for non-chord tones + slight parsimony preference for clean triads
            non_chord = np.ones(12, dtype=np.float32) - (tmpl > 0).astype(np.float32)
            tmpl_norm = tmpl / float(np.linalg.norm(tmpl))
            complexity_penalty = 0.035 * max(0, len(intervals) - 3)
            score = float(np.dot(v, tmpl_norm)) - 0.14 * float(np.dot(v, non_chord)) - complexity_penalty
            if score > best_score:
                best_score = score
                root_label = FLAT_FRIENDLY[root] if suffix in ("", "7", "7b9") else NOTE_NAMES[root]
                best_name = f"{root_label}{suffix}"

    return best_name if best_score >= 0.42 else None


def _chord_root(chord_name: str) -> Optional[int]:
    if not chord_name:
        return None
    for idx in range(12):
        for table in (FLAT_FRIENDLY, NOTE_NAMES):
            sym = table[idx]
            if chord_name.startswith(sym):
                if len(sym) == 1 and len(chord_name) > 1 and chord_name[1] in ("#", "b"):
                    continue
                return idx
    return None


def _analyze_scale_and_cadence(
    global_chroma: np.ndarray,
    measure_chords: list[Optional[str]],
    mode: MixerMode,
) -> tuple[str, Optional[str]]:
    """Detect musical scale and, in Flamenco mode, identify Phrygian/Andalusian cadence."""
    norm = float(np.linalg.norm(global_chroma))
    if norm < 1e-5:
        return ("E Phrygian (Por Arriba)" if mode == "flamenco" else "Unknown Scale"), None

    v = global_chroma / norm

    if mode == "flamenco":
        scale_defs = [
            ("Phrygian", [1.0, 0.9, 0.1, 0.85, 0.2, 0.85, 0.1, 0.95, 0.85, 0.1, 0.85, 0.1]),
            ("Phrygian Dominant", [1.0, 0.9, 0.1, 0.15, 0.9, 0.85, 0.1, 0.95, 0.85, 0.1, 0.85, 0.1]),
            ("Natural Minor", [1.0, 0.1, 0.8, 0.9, 0.1, 0.85, 0.1, 0.95, 0.8, 0.1, 0.85, 0.1]),
        ]
    else:
        scale_defs = [
            ("Major", [1.0, 0.1, 0.85, 0.1, 0.9, 0.85, 0.1, 0.95, 0.1, 0.85, 0.1, 0.85]),
            ("Natural Minor", [1.0, 0.1, 0.85, 0.9, 0.1, 0.85, 0.1, 0.95, 0.85, 0.1, 0.85, 0.1]),
            ("Dorian", [1.0, 0.1, 0.85, 0.9, 0.1, 0.85, 0.1, 0.95, 0.1, 0.85, 0.85, 0.1]),
            ("Mixolydian", [1.0, 0.1, 0.85, 0.1, 0.9, 0.85, 0.1, 0.95, 0.1, 0.85, 0.85, 0.1]),
            ("Phrygian", [1.0, 0.9, 0.1, 0.85, 0.2, 0.85, 0.1, 0.95, 0.85, 0.1, 0.85, 0.1]),
        ]

    best_score = -1.0
    best_root = 4
    best_scale_name = "Phrygian"

    for root in range(12):
        for s_name, weights in scale_defs:
            tmpl = np.roll(np.array(weights, dtype=np.float32), root)
            tmpl /= float(np.linalg.norm(tmpl))
            score = float(np.dot(v, tmpl))
            if mode == "flamenco" and "Phrygian" in s_name:
                score += 0.04
                if root in FLAMENCO_PALO_POSITIONS:
                    score += 0.025
            if score > best_score:
                best_score = score
                best_root = root
                best_scale_name = s_name

    root_name = FLAT_FRIENDLY[best_root] if "Phrygian" in best_scale_name else NOTE_NAMES[best_root]
    if mode == "flamenco" and "Phrygian" in best_scale_name and best_root in FLAMENCO_PALO_POSITIONS:
        detected_scale = f"{root_name} {best_scale_name} ({FLAMENCO_PALO_POSITIONS[best_root]})"
    else:
        detected_scale = f"{root_name} {best_scale_name}"

    # Collapse consecutive chords sharing the same root so variations (e.g. Am -> Am7) stay one step
    seq: list[tuple[int, str]] = []
    for ch in measure_chords:
        if not ch:
            continue
        r = _chord_root(ch)
        if r is not None and (not seq or seq[-1][0] != r):
            seq.append((r, ch))

    cadence: Optional[str] = None
    roots_only = [r for r, _ in seq]

    # Candidate tonics: detected scale root first, then common flamenco/guitar tonics
    candidate_tonics = [best_root] + [
        t for t in (4, 9, 6, 11, 1, 2, 7, 0, 5, 10, 3, 8) if t != best_root
    ]

    # 1. Full Andalusian Cadence: iv -> bIII -> bII -> I (e.g. Am -> G -> F -> E)
    for tonic in candidate_tonics:
        iv = (tonic + 5) % 12
        biii = (tonic + 3) % 12
        bii = (tonic + 1) % 12
        for i in range(len(roots_only) - 3):
            if roots_only[i : i + 4] == [iv, biii, bii, tonic]:
                ch_str = " -> ".join(seq[j][1] for j in range(i, i + 4))
                cadence = f"Andalusian Cadence: {ch_str} (iv - bIII - bII - I)"
                break
        if cadence:
            break

    # 2. 3-step Andalusian Descent: bIII -> bII -> I (e.g. G -> F -> E)
    if not cadence:
        for tonic in candidate_tonics:
            biii = (tonic + 3) % 12
            bii = (tonic + 1) % 12
            for i in range(len(roots_only) - 2):
                if roots_only[i : i + 3] == [biii, bii, tonic]:
                    ch_str = " -> ".join(seq[j][1] for j in range(i, i + 3))
                    cadence = f"Andalusian Cadence: {ch_str} (bIII - bII - I)"
                    break
            if cadence:
                break

    # 3. Phrygian Cadence: bII -> I (e.g. F -> E or Bb -> A)
    if not cadence:
        for tonic in candidate_tonics:
            bii = (tonic + 1) % 12
            for i in range(len(roots_only) - 1):
                if roots_only[i] == bii and roots_only[i + 1] == tonic:
                    cadence = f"Phrygian Cadence: {seq[i][1]} -> {seq[i+1][1]} (bII - I)"
                    break
            if cadence:
                break

    # 4. Authentic (V -> I) or Plagal (IV -> I) Cadence on detected tonic
    if not cadence:
        v_root = (best_root + 7) % 12
        iv_root = (best_root + 5) % 12
        for i in range(len(roots_only) - 1):
            if roots_only[i] == v_root and roots_only[i + 1] == best_root:
                cadence = f"Authentic Cadence: {seq[i][1]} -> {seq[i+1][1]} (V - I)"
                break
            if roots_only[i] == iv_root and roots_only[i + 1] == best_root:
                cadence = f"Plagal Cadence: {seq[i][1]} -> {seq[i+1][1]} (IV - I)"
                break

    # 5. Fallback to actual observed chord movement (never invent unplayed chords)
    if not cadence and len(seq) >= 2:
        preview = " -> ".join(ch for _, ch in seq[:4])
        cadence = f"Progression: {preview}"
    elif not cadence and len(seq) == 1:
        cadence = f"Tonic Vamp ({seq[0][1]})"

    return detected_scale, cadence


def _render_ascii_tab(
    measures: list[TabMeasure],
    string_labels: list[str],
    beats_per_measure: int = 4,
    subdivision: int = 16,
    bars_per_row: int = 4,
) -> str:
    """Render structured measures (with chord headers) into ASCII guitar tablature."""
    if not measures:
        return "No guitar notes detected at the current sensitivity setting."

    # Slots per beat = 4 for 16th-grid in 4/4 or 3/4; 2 for 8th-grid or 6/8 or 12/8
    slots_per_beat = 2 if (beats_per_measure >= 6 or subdivision == 8) else 4
    slots_per_bar = beats_per_measure * slots_per_beat
    bars_per_row = 2 if beats_per_measure >= 12 else (3 if beats_per_measure == 6 else bars_per_row)
    rows: list[str] = []

    for row_start in range(0, len(measures), bars_per_row):
        chunk = measures[row_start : row_start + bars_per_row]
        header_parts = ["  "]
        grid_lines = [f"{lbl}|" for lbl in string_labels]

        for measure in chunk:
            slots: list[dict[int, str]] = [dict() for _ in range(slots_per_bar)]
            for note in measure.notes:
                slot = int(round((note.beat - 1.0) * slots_per_beat))
                slot = max(0, min(slots_per_bar - 1, slot))
                slots[slot][note.string - 1] = str(note.fret)

            bar_widths: list[int] = []
            for slot_dict in slots:
                max_len = max((len(v) for v in slot_dict.values()), default=1)
                bar_widths.append(max(1, max_len) + 1)

            bar_str_len = sum(bar_widths)
            chord_tag = f" [{measure.chord}]" if measure.chord else ""
            bar_label = f"M{measure.index}{chord_tag}"
            header_parts.append(bar_label.ljust(bar_str_len + 1))

            for s_idx in range(6):
                seg = ""
                for slot_idx, width in enumerate(bar_widths):
                    val = slots[slot_idx].get(s_idx, "-")
                    seg += val.ljust(width, "-")
                grid_lines[s_idx] += seg + "|"

        rows.append("".join(header_parts).rstrip())
        rows.extend(grid_lines)
        rows.append("")

    return "\n".join(rows).rstrip()


def _predict_basic_pitch(guitar_wav: Path, sensitivity: float):
    from basic_pitch import ICASSP_2022_MODEL_PATH
    from basic_pitch.inference import predict

    onset_threshold = max(0.2, min(0.85, 0.85 - sensitivity * 0.55))
    frame_threshold = max(0.15, min(0.75, 0.70 - sensitivity * 0.55))

    model_path = ICASSP_2022_MODEL_PATH
    onnx_candidate = Path(str(ICASSP_2022_MODEL_PATH)).with_suffix(".onnx")
    if onnx_candidate.exists():
        model_path = onnx_candidate
    elif not Path(str(ICASSP_2022_MODEL_PATH)).exists():
        parent_onnx = Path(str(ICASSP_2022_MODEL_PATH)).parent / "nmp.onnx"
        if parent_onnx.exists():
            model_path = parent_onnx

    _, midi_data, note_events = predict(
        str(guitar_wav),
        model_or_model_path=model_path,
        onset_threshold=onset_threshold,
        frame_threshold=frame_threshold,
        minimum_note_length=55.0,
        minimum_frequency=75.0,
        maximum_frequency=1350.0,
        melodia_trick=True,
    )
    return midi_data, note_events


def generate_guitar_tab(
    job_id: str,
    job_dir: Path,
    bpm: float,
    beat_offset: float,
    duration: float,
    tuning: Literal["standard", "drop_d"] = "standard",
    sensitivity: float = 0.45,
    quantize_subdivision: Literal[8, 16] = 16,
    mode: MixerMode = "generic",
    rhythm: RhythmType = "4/4",
) -> GuitarTabResponse:
    """Transcribe the isolated guitar stem into chords, scale/cadence, interactive & ASCII tabs."""
    guitar_wav = job_dir / "stems" / "guitar.wav"
    if not guitar_wav.exists():
        guitar_wav = job_dir / "input.wav"
    if not guitar_wav.exists():
        raise FileNotFoundError("No audio stem available for guitar transcription.")

    tuning_label, open_midis, string_labels = TUNINGS[tuning]
    min_midi = min(open_midis)
    max_midi = max(open_midis) + MAX_FRET
    beats_per_measure = RHYTHM_BEATS.get(rhythm, 4)

    midi_data, note_events = _predict_basic_pitch(guitar_wav, sensitivity)
    chroma, sr, hop = _compute_guitar_chroma(job_dir, guitar_wav)

    midi_out = job_dir / f"guitar_tab_{tuning}.mid"
    if isinstance(midi_data, pretty_midi.PrettyMIDI):
        midi_data.write(str(midi_out))

    filtered = []
    for start_t, end_t, pitch_midi, amplitude, _bends in note_events:
        pitch = int(round(pitch_midi))
        dur = float(end_t - start_t)
        if min_midi <= pitch <= max_midi and dur >= 0.055 and amplitude >= 0.15:
            filtered.append((float(start_t), max(0.06, dur), pitch, float(amplitude)))

    filtered.sort(key=lambda item: (item[0], -item[2]))

    clusters: list[list[tuple[float, float, int, float]]] = []
    for ev in filtered:
        if not clusters or (ev[0] - clusters[-1][0][0]) > 0.04:
            clusters.append([ev])
        else:
            clusters[-1].append(ev)

    safe_bpm = bpm if bpm > 20 else 120.0
    beat_sec = 60.0 / safe_bpm
    bar_sec = beat_sec * beats_per_measure
    total_bars = max(1, int(math.ceil(max(0.1, duration - beat_offset) / bar_sec)))

    measures_map: dict[int, list[TabNote]] = {i: [] for i in range(1, total_bars + 1)}
    prev_hand_pos = 3.0
    total_notes = 0
    step = 1.0 / (2.0 if (beats_per_measure >= 6 or quantize_subdivision == 8) else 4.0)

    for cluster in clusters:
        cluster_time = sum(c[0] for c in cluster) / len(cluster)
        by_pitch: dict[int, tuple[float, float, float]] = {}
        for s_t, d_t, p_m, amp in cluster:
            if p_m not in by_pitch or amp > by_pitch[p_m][2]:
                by_pitch[p_m] = (s_t, d_t, amp)

        voicing, prev_hand_pos = _assign_chord_voicings(
            list(by_pitch.keys()), open_midis, prev_hand_pos
        )
        if not voicing:
            continue

        rel_t = max(0.0, cluster_time - beat_offset)
        measure_idx = min(total_bars, int(rel_t // bar_sec) + 1)
        pos_in_bar = rel_t - (measure_idx - 1) * bar_sec
        beat_pos = 1.0 + (pos_in_bar / beat_sec)
        beat_pos = round(beat_pos / step) * step
        beat_pos = max(1.0, min(float(beats_per_measure) + 0.99, round(beat_pos, 3)))

        for midi_val, string_num, fret in voicing:
            _s_t, dur, amp = by_pitch[midi_val]
            note = TabNote(
                time=round(cluster_time, 3),
                duration=round(dur, 3),
                measure=measure_idx,
                beat=beat_pos,
                string=string_num,
                fret=fret,
                midi=midi_val,
                note_name=midi_to_note_name(midi_val),
                velocity=round(min(1.0, amp), 2),
            )
            measures_map[measure_idx].append(note)
            total_notes += 1

    measures: list[TabMeasure] = []
    chords_seen: list[str] = []
    measure_chords: list[Optional[str]] = []

    for m_idx in range(1, total_bars + 1):
        m_start = beat_offset + (m_idx - 1) * bar_sec
        m_end = m_start + bar_sec
        m_notes = sorted(measures_map[m_idx], key=lambda n: (n.beat, n.string))

        # Blend CQT chroma + transcribed note pitch classes for measure chord detection
        f_start = max(0, int(librosa.time_to_frames(m_start, sr=sr, hop_length=hop)))
        f_end = min(chroma.shape[1], max(f_start + 1, int(librosa.time_to_frames(m_end, sr=sr, hop_length=hop))))
        pc_vec = np.mean(chroma[:, f_start:f_end], axis=1) if chroma.shape[1] > 0 else np.zeros(12, dtype=np.float32)

        note_pc = np.zeros(12, dtype=np.float32)
        for n in m_notes:
            note_pc[n.midi % 12] += n.velocity
        if float(np.linalg.norm(note_pc)) > 0:
            note_pc /= float(np.linalg.norm(note_pc))
            pc_vec = 0.65 * (pc_vec / max(1e-6, float(np.linalg.norm(pc_vec)))) + 0.35 * note_pc

        chord = _match_chord(pc_vec, mode)
        measure_chords.append(chord)
        if chord and chord not in chords_seen:
            chords_seen.append(chord)

        measures.append(
            TabMeasure(
                index=m_idx,
                start_time=round(m_start, 3),
                end_time=round(m_end, 3),
                chord=chord,
                notes=m_notes,
            )
        )

    global_chroma = np.mean(chroma, axis=1) if chroma.shape[1] > 0 else np.zeros(12, dtype=np.float32)
    detected_scale, cadence = _analyze_scale_and_cadence(global_chroma, measure_chords, mode)

    ascii_tab = _render_ascii_tab(
        measures,
        string_labels,
        beats_per_measure=beats_per_measure,
        subdivision=quantize_subdivision,
    )

    resp = GuitarTabResponse(
        job_id=job_id,
        mode=mode,
        tuning=tuning,
        tuning_label=tuning_label,
        bpm=safe_bpm,
        time_signature=rhythm,
        beats_per_measure=beats_per_measure,
        chords_used=chords_seen[:12],
        detected_scale=detected_scale,
        cadence=cadence,
        measures=measures,
        ascii_tab=ascii_tab,
        note_count=total_notes,
    )

    safe_rhythm = rhythm.replace("/", "-")
    tab_json = job_dir / f"guitar_tab_{mode}_{tuning}_{safe_rhythm}.json"
    tab_json.write_text(resp.model_dump_json(indent=2), encoding="utf-8")
    return resp
