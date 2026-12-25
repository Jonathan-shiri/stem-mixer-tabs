from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Literal, Optional

import httpx
import yt_dlp
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

SPOTIFY_URL_RE = re.compile(
    r"(?:https?://open\.spotify\.com/(?:intl-[a-z-]+/)?(track|playlist|album)/([A-Za-z0-9]+))"
    r"|(?:spotify:(track|playlist|album):([A-Za-z0-9]+))"
)
YOUTUBE_URL_RE = re.compile(
    r"(?:https?://(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)/.+)",
    re.IGNORECASE,
)
INSTAGRAM_URL_RE = re.compile(
    r"(?:https?://(?:www\.)?instagram\.com/(?:reel|reels|p|tv)/[A-Za-z0-9_-]+)",
    re.IGNORECASE,
)
TIKTOK_URL_RE = re.compile(
    r"(?:https?://(?:www\.|vm\.|vt\.|m\.)?tiktok\.com/.+)",
    re.IGNORECASE,
)
SOUNDCLOUD_URL_RE = re.compile(
    r"(?:https?://(?:www\.|m\.)?soundcloud\.com/.+)",
    re.IGNORECASE,
)
NEXT_DATA_RE = re.compile(r'<script[^>]*id="__NEXT_DATA__"[^>]*>(.*?)</script>', re.DOTALL)

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9",
}

CACHE_DIR = Path(tempfile.gettempdir()) / "musimix_fetcher_cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
MAX_CACHE_DIRS = 12


class TrackInfo(BaseModel):
    id: str
    title: str
    artist: str = "Unknown Artist"
    album: Optional[str] = None
    duration_ms: Optional[int] = None
    cover_url: Optional[str] = None
    spotify_url: Optional[str] = None
    youtube_url: Optional[str] = None
    instagram_url: Optional[str] = None
    media_url: Optional[str] = None
    source_type: Literal["spotify", "youtube", "instagram", "tiktok", "soundcloud", "upload"] = "spotify"


class ResolveUrlRequest(BaseModel):
    url: str = Field(..., min_length=5)


class ResolveUrlResponse(BaseModel):
    kind: Literal["track", "playlist", "album"]
    title: str
    cover_url: Optional[str] = None
    tracks: list[TrackInfo]


class FetchAudioRequest(BaseModel):
    track: TrackInfo
    mode: str = "generic"


app = FastAPI(title="MusiMix Cloud Link Fetcher", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _get_cookies_file() -> Optional[str]:
    cookie_path = CACHE_DIR / "runtime_cookies.txt"
    raw = os.getenv("YTDLP_COOKIES_TXT", "").strip()
    b64 = os.getenv("YTDLP_COOKIES_B64", "").strip()
    if b64:
        try:
            raw = base64.b64decode(b64).decode("utf-8", errors="replace").strip()
        except Exception:
            pass
    if raw:
        cookie_path.write_text(raw, encoding="utf-8")
        return str(cookie_path)
    return None


def _prune_cache() -> None:
    dirs = [d for d in CACHE_DIR.iterdir() if d.is_dir()]
    if len(dirs) <= MAX_CACHE_DIRS:
        return
    dirs.sort(key=lambda d: d.stat().st_mtime)
    for old in dirs[: len(dirs) - MAX_CACHE_DIRS]:
        shutil.rmtree(old, ignore_errors=True)


def _yt_opts(extra: Optional[dict] = None) -> dict:
    opts: dict = {
        "quiet": True,
        "no_warnings": True,
    }
    pot_url = os.getenv("POT_BASE_URL", "").strip()
    if pot_url:
        opts["extractor_args"] = {
            "youtubepot-bgutilhttp": {"base_url": [pot_url]},
        }
    cookies_file = _get_cookies_file()
    if cookies_file:
        opts["cookiefile"] = cookies_file
    if extra:
        opts.update(extra)
    return opts


def _resolve_youtube_sync(url: str) -> ResolveUrlResponse:
    with yt_dlp.YoutubeDL(_yt_opts({"extract_flat": "in_playlist", "skip_download": True})) as ydl:
        info = ydl.extract_info(url, download=False)
    if not info:
        raise RuntimeError("Could not read metadata from YouTube URL.")

    entries = info.get("entries")
    if entries is not None:
        tracks: list[TrackInfo] = []
        cover = info.get("thumbnail") or (info.get("thumbnails") or [{}])[-1].get("url")
        for idx, item in enumerate(list(entries)[:100]):
            if not item:
                continue
            vid = item.get("id") or f"yt_{idx}"
            vurl = item.get("url") or f"https://www.youtube.com/watch?v={vid}"
            if not str(vurl).startswith("http"):
                vurl = f"https://www.youtube.com/watch?v={vid}"
            dur = item.get("duration")
            thumb = item.get("thumbnail") or (item.get("thumbnails") or [{}])[-1].get("url")
            tracks.append(
                TrackInfo(
                    id=vid,
                    title=item.get("title") or f"YouTube Track {idx + 1}",
                    artist=item.get("uploader") or item.get("channel") or "YouTube",
                    duration_ms=int(dur * 1000) if dur else None,
                    cover_url=thumb or cover,
                    youtube_url=vurl,
                    source_type="youtube",
                )
            )
        if not tracks:
            raise RuntimeError("No playable videos found in this YouTube playlist.")
        return ResolveUrlResponse(
            kind="playlist",
            title=info.get("title") or "YouTube Playlist",
            cover_url=cover,
            tracks=tracks,
        )

    vid = info.get("id") or "youtube"
    watch_url = info.get("webpage_url") or url
    dur = info.get("duration")
    cover = info.get("thumbnail")
    title = info.get("track") or info.get("title") or "YouTube Track"
    artist = info.get("artist") or info.get("uploader") or info.get("channel") or "YouTube"
    track = TrackInfo(
        id=vid,
        title=title,
        artist=artist,
        duration_ms=int(dur * 1000) if dur else None,
        cover_url=cover,
        youtube_url=watch_url,
        source_type="youtube",
    )
    return ResolveUrlResponse(kind="track", title=title, cover_url=cover, tracks=[track])


def _resolve_single_media_sync(
    url: str,
    source_type: Literal["instagram", "tiktok", "soundcloud"],
    fallback_label: str,
) -> ResolveUrlResponse:
    with yt_dlp.YoutubeDL(_yt_opts({"noplaylist": True, "skip_download": True})) as ydl:
        info = ydl.extract_info(url, download=False)
    if not info:
        raise RuntimeError(
            f"Could not extract {fallback_label} metadata (post must be public unless cookies are configured)."
        )
    if info.get("entries"):
        info = next((e for e in info["entries"] if e), info)
    item_id = info.get("id") or hashlib.sha1(url.encode("utf-8")).hexdigest()[:10]
    raw_title = (info.get("title") or info.get("description") or f"{fallback_label} Audio").strip()
    title = raw_title.splitlines()[0][:80] or fallback_label
    artist = info.get("uploader") or info.get("channel") or fallback_label
    dur = info.get("duration")
    cover = info.get("thumbnail")
    web_url = info.get("webpage_url") or url
    track = TrackInfo(
        id=item_id,
        title=title,
        artist=artist,
        duration_ms=int(dur * 1000) if dur else None,
        cover_url=cover,
        instagram_url=web_url if source_type == "instagram" else None,
        media_url=web_url,
        source_type=source_type,
    )
    return ResolveUrlResponse(kind="track", title=title, cover_url=cover, tracks=[track])


async def _resolve_spotify(kind: str, entity_id: str) -> ResolveUrlResponse:
    async with httpx.AsyncClient() as client:
        cid = os.getenv("SPOTIFY_CLIENT_ID")
        csec = os.getenv("SPOTIFY_CLIENT_SECRET")
        if cid and csec:
            try:
                raw = base64.b64encode(f"{cid}:{csec}".encode()).decode()
                tok_r = await client.post(
                    "https://accounts.spotify.com/api/token",
                    headers={"Authorization": f"Basic {raw}"},
                    data={"grant_type": "client_credentials"},
                    timeout=15.0,
                )
                if tok_r.status_code == 200:
                    auth = {"Authorization": f"Bearer {tok_r.json()['access_token']}"}
                    if kind == "track":
                        r = await client.get(
                            f"https://api.spotify.com/v1/tracks/{entity_id}", headers=auth, timeout=15.0
                        )
                        r.raise_for_status()
                        d = r.json()
                        cover = (d.get("album", {}).get("images") or [{}])[0].get("url")
                        artists = ", ".join(a["name"] for a in d.get("artists", [])) or "Unknown"
                        t = TrackInfo(
                            id=d["id"],
                            title=d["name"],
                            artist=artists,
                            album=d.get("album", {}).get("name"),
                            duration_ms=d.get("duration_ms"),
                            cover_url=cover,
                            spotify_url=f"https://open.spotify.com/track/{d['id']}",
                            source_type="spotify",
                        )
                        return ResolveUrlResponse(kind="track", title=t.title, cover_url=cover, tracks=[t])
            except Exception:
                pass

        embed_url = f"https://open.spotify.com/embed/{kind}/{entity_id}"
        resp = await client.get(embed_url, headers=HEADERS, timeout=20.0, follow_redirects=True)
        resp.raise_for_status()
        m = NEXT_DATA_RE.search(resp.text)
        if not m:
            raise RuntimeError("Could not parse Spotify metadata.")
        payload = json.loads(m.group(1))
        entity = (
            payload.get("props", {})
            .get("pageProps", {})
            .get("state", {})
            .get("data", {})
            .get("entity", {})
        )
        if not entity:
            raise RuntimeError("Spotify entity was empty (playlist may be private).")

        cover = None
        for key in ("coverArt", "visualIdentity"):
            block = entity.get(key) or {}
            for lk in ("sources", "image"):
                items = block.get(lk)
                if isinstance(items, list) and items and items[0].get("url"):
                    cover = items[0]["url"]
                    break

        if kind == "track":
            artists = ", ".join(
                a.get("name", "") for a in entity.get("artists", []) if a.get("name")
            ) or entity.get("subtitle", "Unknown Artist")
            title = entity.get("name") or entity.get("title") or "Unknown Track"
            t = TrackInfo(
                id=entity_id,
                title=title,
                artist=artists,
                duration_ms=entity.get("duration"),
                cover_url=cover,
                spotify_url=f"https://open.spotify.com/track/{entity_id}",
                source_type="spotify",
            )
            return ResolveUrlResponse(kind="track", title=title, cover_url=cover, tracks=[t])

        title = entity.get("name") or entity.get("title") or f"Spotify {kind.title()}"
        tracks: list[TrackInfo] = []
        for idx, item in enumerate(entity.get("trackList", [])):
            uri = item.get("uri") or ""
            tid = uri.split(":")[-1] if ":" in uri else f"{entity_id}_{idx}"
            tracks.append(
                TrackInfo(
                    id=tid,
                    title=item.get("title") or "Unknown Track",
                    artist=item.get("subtitle") or "Unknown Artist",
                    duration_ms=item.get("duration"),
                    cover_url=cover,
                    spotify_url=f"https://open.spotify.com/track/{tid}" if ":" in uri else None,
                    source_type="spotify",
                )
            )
        if not tracks:
            raise RuntimeError("No tracks found in this Spotify playlist.")
        return ResolveUrlResponse(kind=kind, title=title, cover_url=cover, tracks=tracks)  # type: ignore[arg-type]


def _download_mp3_sync(track: TrackInfo) -> Path:
    _prune_cache()
    key = hashlib.sha1(f"{track.source_type}:{track.id}:{track.title}:{track.artist}".encode()).hexdigest()[:14]
    job_dir = CACHE_DIR / key
    job_dir.mkdir(parents=True, exist_ok=True)
    out_mp3 = job_dir / "audio.mp3"
    if out_mp3.exists() and out_mp3.stat().st_size > 0:
        return out_mp3

    primary_artist = track.artist.split(",")[0].strip()
    if track.source_type == "youtube" and track.youtube_url:
        queries = [track.youtube_url]
    elif track.source_type == "instagram" and (track.instagram_url or track.media_url):
        queries = [track.instagram_url or track.media_url or ""]
    elif track.source_type in ("tiktok", "soundcloud") and track.media_url:
        queries = [track.media_url]
    else:
        queries = [
            f"ytsearch1:{primary_artist} - {track.title} official audio",
            f"ytsearch1:{primary_artist} - {track.title}",
            f"ytsearch1:{track.artist} - {track.title}",
            f"scsearch1:{primary_artist} - {track.title}",
        ]

    last_err: Optional[Exception] = None
    for q in queries:
        for leftover in job_dir.glob("raw.*"):
            leftover.unlink(missing_ok=True)
        try:
            opts = _yt_opts(
                {
                    "format": "bestaudio/best",
                    "outtmpl": str(job_dir / "raw.%(ext)s"),
                    "noplaylist": True,
                }
            )
            with yt_dlp.YoutubeDL(opts) as ydl:
                ydl.download([q])
            raw_files = [
                p
                for p in job_dir.glob("raw.*")
                if p.is_file() and not p.name.endswith(".part") and p.stat().st_size > 0
            ]
            if not raw_files:
                continue
            raw_path = raw_files[0]
            cmd = [
                "ffmpeg",
                "-y",
                "-i",
                str(raw_path),
                "-vn",
                "-ar",
                "44100",
                "-ac",
                "2",
                "-b:a",
                "192k",
                str(out_mp3),
            ]
            proc = subprocess.run(cmd, capture_output=True, encoding="utf-8", errors="replace", check=False)
            raw_path.unlink(missing_ok=True)
            if proc.returncode != 0 or not out_mp3.exists():
                raise RuntimeError(f"FFmpeg MP3 conversion failed: {proc.stderr[-300:]}")
            return out_mp3
        except Exception as exc:  # noqa: BLE001
            last_err = exc

    raise RuntimeError(
        f"Could not fetch audio for '{track.title}' ({last_err}). "
        "Note: private/age-gated links or strict datacenter IP blocks may require YTDLP_COOKIES_TXT on the server."
    )


@app.get("/api/health")
async def health() -> dict:
    return {"status": "ok", "app": "MusiMix Link Fetcher", "mode": "fetcher_only"}


@app.get("/api/jobs")
async def list_jobs() -> list:
    return []


@app.post("/api/spotify/resolve", response_model=ResolveUrlResponse)
@app.post("/api/resolve", response_model=ResolveUrlResponse)
async def resolve_link(req: ResolveUrlRequest) -> ResolveUrlResponse:
    url = req.url.strip()
    try:
        if YOUTUBE_URL_RE.search(url):
            return await asyncio.to_thread(_resolve_youtube_sync, url)
        if INSTAGRAM_URL_RE.search(url):
            return await asyncio.to_thread(_resolve_single_media_sync, url, "instagram", "Instagram")
        if TIKTOK_URL_RE.search(url):
            return await asyncio.to_thread(_resolve_single_media_sync, url, "tiktok", "TikTok")
        if SOUNDCLOUD_URL_RE.search(url):
            return await asyncio.to_thread(_resolve_single_media_sync, url, "soundcloud", "SoundCloud")
        m = SPOTIFY_URL_RE.search(url)
        if m:
            kind = m.group(1) or m.group(3)
            entity_id = m.group(2) or m.group(4)
            return await _resolve_spotify(kind, entity_id)
        raise ValueError(
            "Unsupported link. Paste a Spotify, YouTube, TikTok, SoundCloud, or public Instagram URL."
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Failed to read link metadata: {exc}") from exc


@app.post("/api/audio/fetch")
async def fetch_audio(req: FetchAudioRequest) -> FileResponse:
    try:
        mp3_path = await asyncio.to_thread(_download_mp3_sync, req.track)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "_", req.track.title).strip("_") or "track"
    return FileResponse(path=mp3_path, media_type="audio/mpeg", filename=f"{safe_name}.mp3")
