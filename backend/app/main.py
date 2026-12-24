from __future__ import annotations

import os

# Leave CPU headroom for the browser's real-time audio engine during AI inference
_WORK_THREADS = str(max(2, min(8, (os.cpu_count() or 8) - 2)))
os.environ.setdefault("OMP_NUM_THREADS", _WORK_THREADS)
os.environ.setdefault("MKL_NUM_THREADS", _WORK_THREADS)
os.environ.setdefault("OPENBLAS_NUM_THREADS", _WORK_THREADS)
os.environ.setdefault("NUMBA_NUM_THREADS", _WORK_THREADS)

import asyncio
import hashlib
import re
import shutil
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel

from .audio_source import convert_to_wav, fetch_track_audio
from .exporter import export_custom_mix
from .models import (
    GuitarTabRequest,
    GuitarTabResponse,
    JobStatus,
    MixerMode,
    MixerSettings,
    ProcessTrackRequest,
    ResolveUrlRequest,
    ResolveUrlResponse,
    RhythmUpdateRequest,
    TrackInfo,
    VocalAnalysisRequest,
    VocalAnalysisResponse,
)
from .separator import detect_rhythm_and_bpm, ensure_flamenco_stems, separate_stems
from .spotify import resolve_spotify_url
from .tab_generator import generate_guitar_tab
from .vocal_analyzer import analyze_vocals

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data" / "jobs"
DATA_DIR.mkdir(parents=True, exist_ok=True)
AUDIO_CACHE_DIR = BASE_DIR / "data" / "audio_cache"
AUDIO_CACHE_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="MusiMix AI Audio & Flamenco Guitar Tab API", version="0.2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

EXECUTOR = ThreadPoolExecutor(max_workers=1)
JOBS: Dict[str, JobStatus] = {}


def _job_id_for_track(track: TrackInfo) -> str:
    raw = f"{track.source_type}:{track.id}:{track.title}:{track.artist}"
    digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]
    safe_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", track.title).strip("-").lower()[:24]
    return f"{safe_slug or 'track'}-{digest}"


def _persist_job(job: JobStatus) -> None:
    job_dir = DATA_DIR / job.job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    (job_dir / "job.json").write_text(job.model_dump_json(indent=2), encoding="utf-8")


def _load_existing_jobs() -> None:
    if not DATA_DIR.exists():
        return
    for job_file in DATA_DIR.glob("*/job.json"):
        try:
            job = JobStatus.model_validate_json(job_file.read_text(encoding="utf-8"))
            if job.status not in ("ready", "error"):
                job.status = "error"
                job.error = "Server restarted while processing. Click retry to re-run."
            JOBS[job.job_id] = job
        except Exception:  # noqa: BLE001
            continue


_load_existing_jobs()


def _run_pipeline(job_id: str, has_local_wav: bool = False) -> None:
    job = JOBS[job_id]
    job_dir = DATA_DIR / job_id

    def update(stage: str, progress: int, status: Optional[str] = None) -> None:
        job.stage = stage
        job.progress = progress
        if status:
            job.status = status  # type: ignore[assignment]
        _persist_job(job)

    try:
        input_wav = job_dir / "input.wav"
        if not has_local_wav or not input_wav.exists():
            update("Downloading track audio...", 8, "downloading")
            input_wav = fetch_track_audio(
                job.track,
                job_dir,
                progress_cb=lambda msg, pct: update(msg, pct, "downloading"),
            )

        update("Initializing optimized 6-stem AI separation...", 28, "separating")
        (
            stems,
            flamenco_stems,
            bpm,
            raw_bpm,
            beat_offset,
            duration,
            rhythm,
            rhythm_label,
        ) = separate_stems(
            input_wav,
            job_dir,
            job_id,
            mode=job.mode,
            progress_cb=lambda msg, pct: update(
                msg, pct, "analyzing" if pct >= 90 else "separating"
            ),
        )
        job.stems = stems
        job.flamenco_stems = flamenco_stems
        job.bpm = bpm
        job.raw_bpm = raw_bpm
        job.beat_offset = beat_offset
        job.duration = duration
        job.rhythm = rhythm
        job.rhythm_label = rhythm_label
        job.status = "ready"
        job.progress = 100
        job.stage = "Stems, rhythm & BPM ready"
        job.error = None
        _persist_job(job)
    except Exception as exc:  # noqa: BLE001
        job.status = "error"
        job.stage = "Failed"
        job.error = str(exc)
        _persist_job(job)


@app.get("/api/health")
async def health() -> dict:
    return {"status": "ok", "app": "MusiMix", "jobs_loaded": len(JOBS)}


@app.get("/api/jobs", response_model=list[JobStatus])
async def list_jobs() -> list[JobStatus]:
    return list(JOBS.values())


@app.post("/api/spotify/resolve", response_model=ResolveUrlResponse)
async def api_resolve_spotify(req: ResolveUrlRequest) -> ResolveUrlResponse:
    try:
        return await resolve_spotify_url(req.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(
            status_code=502,
            detail=f"Failed to read Spotify/YouTube link metadata: {exc}",
        ) from exc


@app.post("/api/audio/fetch")
async def api_fetch_audio_only(req: ProcessTrackRequest) -> FileResponse:
    """Download and normalize a resolved Spotify/YouTube track to WAV for on-device offline AI."""
    cache_id = _job_id_for_track(req.track)
    cache_dir = AUDIO_CACHE_DIR / cache_id
    try:
        wav_path = await asyncio.to_thread(fetch_track_audio, req.track, cache_dir, None)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "_", req.track.title).strip("_") or "track"
    return FileResponse(
        path=wav_path,
        media_type="audio/wav",
        filename=f"{safe_name}.wav",
    )


@app.post("/api/jobs/process", response_model=JobStatus)
async def api_process_track(req: ProcessTrackRequest) -> JobStatus:
    job_id = _job_id_for_track(req.track)
    existing = JOBS.get(job_id)
    if existing and existing.status in (
        "ready",
        "queued",
        "downloading",
        "separating",
        "analyzing",
    ):
        if existing.status == "ready" and existing.mode != req.mode:
            existing.mode = req.mode
            if req.mode == "flamenco" and not existing.flamenco_stems:
                existing.flamenco_stems = ensure_flamenco_stems(
                    DATA_DIR / job_id, job_id
                )
            _persist_job(existing)
        return existing

    job = JobStatus(
        job_id=job_id,
        status="queued",
        progress=2,
        stage="Queued for AI processing...",
        track=req.track,
        mode=req.mode,
    )
    JOBS[job_id] = job
    _persist_job(job)

    EXECUTOR.submit(_run_pipeline, job_id, False)
    return job


@app.post("/api/jobs/upload", response_model=JobStatus)
async def api_upload_audio(
    file: UploadFile = File(...),
    mode: MixerMode = Form("generic"),
) -> JobStatus:
    filename = file.filename or "uploaded_track.mp3"
    stem_title = Path(filename).stem.replace("_", " ").strip() or "Uploaded Track"
    unique_id = uuid.uuid4().hex[:10]
    track = TrackInfo(
        id=unique_id,
        title=stem_title,
        artist="Local Audio File",
        source_type="upload",
    )
    job_id = _job_id_for_track(track)
    job_dir = DATA_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    raw_upload = job_dir / f"upload_{filename}"
    content = await file.read()
    raw_upload.write_bytes(content)

    try:
        convert_to_wav(raw_upload, job_dir / "input.wav")
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(
            status_code=400, detail=f"Unsupported audio file: {exc}"
        ) from exc
    finally:
        raw_upload.unlink(missing_ok=True)

    job = JobStatus(
        job_id=job_id,
        status="queued",
        progress=20,
        stage="Audio uploaded, queued for stem separation...",
        track=track,
        mode=mode,
    )
    JOBS[job_id] = job
    _persist_job(job)

    EXECUTOR.submit(_run_pipeline, job_id, True)
    return job


@app.get("/api/jobs/{job_id}", response_model=JobStatus)
async def api_get_job(job_id: str) -> JobStatus:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


class ModeSwitchRequest(BaseModel):
    mode: MixerMode


@app.post("/api/jobs/{job_id}/mode", response_model=JobStatus)
async def api_switch_mode(job_id: str, req: ModeSwitchRequest) -> JobStatus:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    job_dir = DATA_DIR / job_id
    if job.status == "ready" and req.mode == "flamenco" and not job.flamenco_stems:
        loop = asyncio.get_running_loop()
        job.flamenco_stems = await loop.run_in_executor(
            EXECUTOR, ensure_flamenco_stems, job_dir, job_id
        )
    job.mode = req.mode
    _persist_job(job)
    return job


@app.post("/api/jobs/{job_id}/rhythm", response_model=JobStatus)
async def api_update_rhythm(job_id: str, req: RhythmUpdateRequest) -> JobStatus:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if job.status != "ready":
        raise HTTPException(status_code=400, detail="Job not ready yet")

    job_dir = DATA_DIR / job_id
    bpm_source = job_dir / "stems" / "drums.wav"
    if not bpm_source.exists():
        bpm_source = job_dir / "input.wav"

    loop = asyncio.get_running_loop()
    bpm, raw_bpm, beat_offset, rhythm, rhythm_label = await loop.run_in_executor(
        EXECUTOR, detect_rhythm_and_bpm, bpm_source, req.mode, req.rhythm
    )
    job.bpm = bpm
    job.raw_bpm = raw_bpm
    job.beat_offset = beat_offset
    job.rhythm = rhythm
    job.rhythm_label = rhythm_label
    _persist_job(job)
    return job


class BeatSyncRequest(BaseModel):
    beat_offset: Optional[float] = None
    bpm: Optional[float] = None


@app.post("/api/jobs/{job_id}/beat-sync", response_model=JobStatus)
async def api_beat_sync(job_id: str, req: BeatSyncRequest) -> JobStatus:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if req.beat_offset is not None:
        job.beat_offset = round(max(0.0, req.beat_offset), 4)
    if req.bpm is not None and 20.0 <= req.bpm <= 320.0:
        job.bpm = round(req.bpm, 1)
    _persist_job(job)
    return job


@app.post("/api/jobs/{job_id}/save", response_model=JobStatus)
async def api_save_job(
    job_id: str, settings: Optional[MixerSettings] = None
) -> JobStatus:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    job.saved = True
    if settings is not None:
        job.mixer_settings = settings
        job.mode = settings.mode
    _persist_job(job)
    return job


@app.delete("/api/jobs/{job_id}")
async def api_delete_job(job_id: str) -> dict:
    job = JOBS.get(job_id)
    job_dir = DATA_DIR / job_id
    if not job and not job_dir.exists():
        raise HTTPException(status_code=404, detail="Job not found")
    if job and job.status in ("queued", "downloading", "separating", "analyzing"):
        raise HTTPException(
            status_code=409,
            detail="Cannot delete a track while it is actively processing.",
        )
    JOBS.pop(job_id, None)
    if job_dir.exists():
        shutil.rmtree(job_dir, ignore_errors=True)
    return {"deleted": job_id}


@app.get("/api/jobs/{job_id}/stems/{stem_filename}")
async def api_get_stem_audio(job_id: str, stem_filename: str):
    if "/" in stem_filename or "\\" in stem_filename or ".." in stem_filename:
        raise HTTPException(status_code=400, detail="Invalid filename")
    stem_path = DATA_DIR / job_id / "stems" / stem_filename
    if not stem_path.exists():
        raise HTTPException(status_code=404, detail="Stem audio not found")
    return FileResponse(
        path=stem_path,
        media_type="audio/wav",
        filename=stem_filename,
    )


@app.post("/api/jobs/{job_id}/tabs", response_model=GuitarTabResponse)
async def api_generate_tabs(
    job_id: str, req: GuitarTabRequest = GuitarTabRequest()
) -> GuitarTabResponse:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if job.status != "ready":
        raise HTTPException(status_code=400, detail="Track stems are not ready yet")

    job_dir = DATA_DIR / job_id
    chosen_rhythm = req.rhythm or job.rhythm
    chosen_bpm = req.bpm_override or job.bpm or 120.0
    loop = asyncio.get_running_loop()
    try:
        resp = await loop.run_in_executor(
            EXECUTOR,
            generate_guitar_tab,
            job_id,
            job_dir,
            chosen_bpm,
            job.beat_offset,
            job.duration or 180.0,
            req.tuning,
            req.sensitivity,
            req.quantize_subdivision,
            req.mode,
            chosen_rhythm,
        )
        job.has_guitar_tab = True
        _persist_job(job)
        return resp
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(
            status_code=500, detail=f"Guitar tab generation failed: {exc}"
        ) from exc


@app.get("/api/jobs/{job_id}/tabs/{tuning}", response_model=GuitarTabResponse)
async def api_get_cached_tab(
    job_id: str,
    tuning: str,
    mode: Optional[MixerMode] = None,
    rhythm: Optional[str] = None,
) -> GuitarTabResponse:
    job_dir = DATA_DIR / job_id
    if mode and rhythm:
        safe_rhythm = rhythm.replace("/", "-")
        cand = job_dir / f"guitar_tab_{mode}_{tuning}_{safe_rhythm}.json"
        if cand.exists():
            return GuitarTabResponse.model_validate_json(cand.read_text(encoding="utf-8"))

    matches = sorted(
        job_dir.glob(f"guitar_tab_*_{tuning}_*.json"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if matches:
        return GuitarTabResponse.model_validate_json(
            matches[0].read_text(encoding="utf-8")
        )
    legacy = job_dir / f"guitar_tab_{tuning}.json"
    if legacy.exists():
        return GuitarTabResponse.model_validate_json(legacy.read_text(encoding="utf-8"))
    raise HTTPException(status_code=404, detail="Guitar tab not generated yet")


@app.get("/api/jobs/{job_id}/tabs/{tuning}/ascii")
async def api_download_ascii_tab(job_id: str, tuning: str):
    tab = await api_get_cached_tab(job_id, tuning)
    return PlainTextResponse(
        content=tab.ascii_tab,
        headers={"Content-Disposition": f'attachment; filename="{job_id}_{tuning}_tab.txt"'},
    )


@app.get("/api/jobs/{job_id}/tabs/{tuning}/midi")
async def api_download_midi_tab(job_id: str, tuning: str):
    midi_file = DATA_DIR / job_id / f"guitar_tab_{tuning}.mid"
    if not midi_file.exists():
        raise HTTPException(status_code=404, detail="MIDI file not found")
    return FileResponse(
        path=midi_file,
        media_type="audio/midi",
        filename=f"{job_id}_{tuning}.mid",
    )


@app.post("/api/jobs/{job_id}/vocals/analyze", response_model=VocalAnalysisResponse)
async def api_analyze_vocals(
    job_id: str, req: VocalAnalysisRequest = VocalAnalysisRequest()
) -> VocalAnalysisResponse:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if job.status != "ready":
        raise HTTPException(status_code=400, detail="Track stems are not ready yet")

    job_dir = DATA_DIR / job_id
    chosen_rhythm = req.rhythm or job.rhythm
    chosen_bpm = req.bpm_override or job.bpm or 120.0
    loop = asyncio.get_running_loop()
    try:
        resp = await loop.run_in_executor(
            EXECUTOR,
            analyze_vocals,
            job_id,
            job_dir,
            chosen_bpm,
            job.beat_offset,
            req.mode,
            req.sensitivity,
            chosen_rhythm,
        )
        job.has_vocal_analysis = True
        _persist_job(job)
        return resp
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(
            status_code=500, detail=f"Vocal pitch analysis failed: {exc}"
        ) from exc


@app.get("/api/jobs/{job_id}/vocals/latest", response_model=VocalAnalysisResponse)
async def api_get_vocal_analysis(
    job_id: str, mode: Optional[MixerMode] = None
) -> VocalAnalysisResponse:
    job_dir = DATA_DIR / job_id
    if mode:
        cand = job_dir / f"vocal_analysis_{mode}.json"
        if cand.exists():
            return VocalAnalysisResponse.model_validate_json(
                cand.read_text(encoding="utf-8")
            )
    matches = sorted(
        job_dir.glob("vocal_analysis_*.json"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if matches:
        return VocalAnalysisResponse.model_validate_json(
            matches[0].read_text(encoding="utf-8")
        )
    raise HTTPException(status_code=404, detail="Vocal analysis not generated yet")


@app.get("/api/jobs/{job_id}/vocals/midi")
async def api_download_vocal_midi(job_id: str):
    midi_file = DATA_DIR / job_id / "vocal_melody.mid"
    if not midi_file.exists():
        raise HTTPException(status_code=404, detail="Vocal MIDI file not found")
    return FileResponse(
        path=midi_file,
        media_type="audio/midi",
        filename=f"{job_id}_vocal_melody.mid",
    )


class ExportMixRequest(BaseModel):
    gains: Dict[str, float]
    pitch_semitones: Dict[str, int] = {}
    speed_ratio: float = 1.0
    format: str = "wav"


@app.post("/api/jobs/{job_id}/export")
async def api_export_mix(job_id: str, req: ExportMixRequest):
    job = JOBS.get(job_id)
    if not job or job.status != "ready":
        raise HTTPException(status_code=400, detail="Job not ready for export")
    job_dir = DATA_DIR / job_id
    loop = asyncio.get_running_loop()
    try:
        out_path = await loop.run_in_executor(
            EXECUTOR,
            export_custom_mix,
            job_dir,
            req.gains,
            req.speed_ratio,
            req.format,
            req.pitch_semitones,
        )
        media = "audio/mpeg" if out_path.suffix == ".mp3" else "audio/wav"
        return FileResponse(
            path=out_path,
            media_type=media,
            filename=f"{job.track.title}_MusiMix{out_path.suffix}",
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=str(exc)) from exc
