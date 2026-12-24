from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path
from typing import Callable, Optional

import imageio_ffmpeg
import yt_dlp

from .models import TrackInfo

BIN_YTDLP = Path(__file__).resolve().parent.parent / "bin" / "yt-dlp.exe"


def get_ffmpeg_exe() -> str:
    """Return path to a working ffmpeg binary (system PATH or bundled imageio-ffmpeg)."""
    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg:
        return system_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def ensure_ffmpeg_on_path() -> str:
    """Ensure ffmpeg's directory is on PATH so torchaudio/demucs/yt-dlp can invoke it."""
    ffmpeg_exe = get_ffmpeg_exe()
    ffmpeg_dir = str(Path(ffmpeg_exe).parent)
    current_path = os.environ.get("PATH", "")
    if ffmpeg_dir not in current_path.split(os.pathsep):
        os.environ["PATH"] = ffmpeg_dir + os.pathsep + current_path
    return ffmpeg_exe


def convert_to_wav(src_path: Path, dst_wav: Path) -> Path:
    """Transcode any audio file to 44.1 kHz 16-bit stereo WAV."""
    ffmpeg_exe = ensure_ffmpeg_on_path()
    dst_wav.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg_exe,
        "-y",
        "-i",
        str(src_path),
        "-ar",
        "44100",
        "-ac",
        "2",
        "-sample_fmt",
        "s16",
        str(dst_wav),
    ]
    proc = subprocess.run(
        cmd, capture_output=True, encoding="utf-8", errors="replace", check=False
    )
    if proc.returncode != 0 or not dst_wav.exists():
        raise RuntimeError(f"FFmpeg conversion failed: {proc.stderr[-500:]}")
    return dst_wav


def _download_with_binary(query: str, job_dir: Path) -> Optional[Path]:
    """Use standalone up-to-date yt-dlp.exe to fetch best audio stream."""
    if not BIN_YTDLP.exists():
        return None
    out_template = str(job_dir / "raw_audio.%(ext)s")
    cmd = [
        str(BIN_YTDLP),
        "--no-playlist",
        "--no-warnings",
        "-f",
        "bestaudio/best",
        "-o",
        out_template,
    ]
    node_exe = shutil.which("node")
    if node_exe:
        cmd.extend(["--js-runtimes", f"node:{node_exe}"])
    cmd.append(query)

    proc = subprocess.run(
        cmd, capture_output=True, encoding="utf-8", errors="replace", check=False
    )
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError(err[-400:] if err else f"yt-dlp exited with code {proc.returncode}")

    downloaded = [
        p
        for p in job_dir.glob("raw_audio.*")
        if p.is_file() and not p.name.endswith(".part") and p.stat().st_size > 0
    ]
    return downloaded[0] if downloaded else None


def _download_with_python_ytdlp(query: str, job_dir: Path, ffmpeg_exe: str) -> Optional[Path]:
    """Fallback to embedded Python yt_dlp library."""
    out_template = str(job_dir / "raw_audio.%(ext)s")
    ydl_opts = {
        "format": "bestaudio/best",
        "outtmpl": out_template,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "ffmpeg_location": ffmpeg_exe,
        "extractor_args": {
            "youtube": {
                "player_client": ["tv", "android_vr", "ios", "android"],
            }
        },
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        ydl.download([query])
    downloaded = [
        p
        for p in job_dir.glob("raw_audio.*")
        if p.is_file() and not p.name.endswith(".part") and p.stat().st_size > 0
    ]
    return downloaded[0] if downloaded else None


def fetch_track_audio(
    track: TrackInfo,
    job_dir: Path,
    progress_cb: Optional[Callable[[str, int], None]] = None,
) -> Path:
    """Search and download matching audio for a Spotify or YouTube track using yt-dlp."""
    ffmpeg_exe = ensure_ffmpeg_on_path()
    job_dir.mkdir(parents=True, exist_ok=True)
    target_wav = job_dir / "input.wav"
    if target_wav.exists():
        return target_wav

    primary_artist = track.artist.split(",")[0].strip()
    if track.source_type == "youtube" and track.youtube_url:
        queries = [track.youtube_url]
        if progress_cb:
            progress_cb(f"Downloading audio from YouTube: {track.title}...", 10)
    elif track.source_type == "instagram" and track.instagram_url:
        queries = [track.instagram_url]
        if progress_cb:
            progress_cb(f"Downloading audio from Instagram: {track.title}...", 10)
    else:
        queries = [
            f"ytsearch1:{primary_artist} - {track.title} official audio",
            f"ytsearch1:{primary_artist} - {track.title}",
            f"ytsearch1:{track.artist} - {track.title}",
        ]
        if progress_cb:
            progress_cb(f"Searching audio for {primary_artist} — {track.title}...", 10)

    last_err: Optional[Exception] = None
    for query in queries:
        for leftover in job_dir.glob("raw_audio.*"):
            leftover.unlink(missing_ok=True)
        try:
            raw_file = _download_with_binary(query, job_dir)
            if raw_file is None:
                raw_file = _download_with_python_ytdlp(query, job_dir, ffmpeg_exe)
            if raw_file and raw_file.exists():
                if progress_cb:
                    progress_cb("Normalizing audio format...", 22)
                convert_to_wav(raw_file, target_wav)
                raw_file.unlink(missing_ok=True)
                return target_wav
        except Exception as exc:  # noqa: BLE001
            last_err = exc

    raise RuntimeError(
        f"Could not fetch audio for '{track.title}' by {track.artist}. "
        f"You can also upload an MP3/WAV file directly. ({last_err})"
    )
