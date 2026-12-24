from __future__ import annotations

import base64
import json
import os
import re
from typing import Literal, Optional, Tuple
import httpx
import yt_dlp

from .models import ResolveUrlResponse, TrackInfo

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
NEXT_DATA_RE = re.compile(
    r'<script[^>]*id="__NEXT_DATA__"[^>]*>(.*?)</script>', re.DOTALL
)

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9",
}


def parse_spotify_url(url: str) -> Tuple[Literal["track", "playlist", "album"], str]:
    """Extract entity type (track/playlist/album) and Spotify ID from a URL or URI."""
    match = SPOTIFY_URL_RE.search(url.strip())
    if not match:
        raise ValueError(
            "Invalid Spotify link. Paste a Spotify track, playlist, or album URL "
            "(e.g. https://open.spotify.com/track/...)."
        )
    kind = match.group(1) or match.group(3)
    entity_id = match.group(2) or match.group(4)
    return kind, entity_id  # type: ignore[return-value]


async def _get_api_token(client: httpx.AsyncClient) -> Optional[str]:
    client_id = os.getenv("SPOTIFY_CLIENT_ID")
    client_secret = os.getenv("SPOTIFY_CLIENT_SECRET")
    if not client_id or not client_secret:
        return None
    raw = base64.b64encode(f"{client_id}:{client_secret}".encode()).decode()
    resp = await client.post(
        "https://accounts.spotify.com/api/token",
        headers={"Authorization": f"Basic {raw}"},
        data={"grant_type": "client_credentials"},
        timeout=15.0,
    )
    if resp.status_code == 200:
        return resp.json().get("access_token")
    return None


async def _resolve_via_api(
    client: httpx.AsyncClient,
    token: str,
    kind: Literal["track", "playlist", "album"],
    entity_id: str,
) -> ResolveUrlResponse:
    auth = {"Authorization": f"Bearer {token}"}
    if kind == "track":
        r = await client.get(
            f"https://api.spotify.com/v1/tracks/{entity_id}", headers=auth, timeout=15.0
        )
        r.raise_for_status()
        data = r.json()
        cover = (data.get("album", {}).get("images") or [{}])[0].get("url")
        artists = ", ".join(a["name"] for a in data.get("artists", [])) or "Unknown Artist"
        track = TrackInfo(
            id=data["id"],
            title=data["name"],
            artist=artists,
            album=data.get("album", {}).get("name"),
            duration_ms=data.get("duration_ms"),
            cover_url=cover,
            spotify_url=f"https://open.spotify.com/track/{data['id']}",
        )
        return ResolveUrlResponse(kind="track", title=track.title, cover_url=cover, tracks=[track])

    if kind == "album":
        r = await client.get(
            f"https://api.spotify.com/v1/albums/{entity_id}", headers=auth, timeout=15.0
        )
        r.raise_for_status()
        data = r.json()
        cover = (data.get("images") or [{}])[0].get("url")
        tracks: list[TrackInfo] = []
        for item in data.get("tracks", {}).get("items", []):
            artists = ", ".join(a["name"] for a in item.get("artists", [])) or "Unknown Artist"
            tracks.append(
                TrackInfo(
                    id=item["id"],
                    title=item["name"],
                    artist=artists,
                    album=data.get("name"),
                    duration_ms=item.get("duration_ms"),
                    cover_url=cover,
                    spotify_url=f"https://open.spotify.com/track/{item['id']}",
                )
            )
        return ResolveUrlResponse(
            kind="album", title=data.get("name", "Spotify Album"), cover_url=cover, tracks=tracks
        )

    # Playlist (paginated)
    r = await client.get(
        f"https://api.spotify.com/v1/playlists/{entity_id}", headers=auth, timeout=15.0
    )
    r.raise_for_status()
    data = r.json()
    cover = (data.get("images") or [{}])[0].get("url")
    tracks = []
    next_url: Optional[str] = f"https://api.spotify.com/v1/playlists/{entity_id}/tracks?limit=100"
    while next_url and len(tracks) < 200:
        page = await client.get(next_url, headers=auth, timeout=15.0)
        page.raise_for_status()
        pdata = page.json()
        for entry in pdata.get("items", []):
            item = entry.get("track")
            if not item or not item.get("id"):
                continue
            item_cover = (item.get("album", {}).get("images") or [{}])[0].get("url") or cover
            artists = ", ".join(a["name"] for a in item.get("artists", [])) or "Unknown Artist"
            tracks.append(
                TrackInfo(
                    id=item["id"],
                    title=item["name"],
                    artist=artists,
                    album=item.get("album", {}).get("name"),
                    duration_ms=item.get("duration_ms"),
                    cover_url=item_cover,
                    spotify_url=f"https://open.spotify.com/track/{item['id']}",
                )
            )
        next_url = pdata.get("next")
    return ResolveUrlResponse(
        kind="playlist",
        title=data.get("name", "Spotify Playlist"),
        cover_url=cover,
        tracks=tracks,
    )


def _extract_cover(entity: dict) -> Optional[str]:
    for key in ("coverArt", "visualIdentity"):
        block = entity.get(key) or {}
        for list_key in ("sources", "image"):
            items = block.get(list_key)
            if isinstance(items, list) and items:
                url = items[0].get("url")
                if url:
                    return url
    return None


async def _resolve_via_embed(
    client: httpx.AsyncClient,
    kind: Literal["track", "playlist", "album"],
    entity_id: str,
) -> ResolveUrlResponse:
    embed_url = f"https://open.spotify.com/embed/{kind}/{entity_id}"
    resp = await client.get(embed_url, headers=HEADERS, timeout=20.0, follow_redirects=True)
    resp.raise_for_status()

    match = NEXT_DATA_RE.search(resp.text)
    if not match:
        raise RuntimeError("Could not parse Spotify embed metadata.")

    payload = json.loads(match.group(1))
    entity = (
        payload.get("props", {})
        .get("pageProps", {})
        .get("state", {})
        .get("data", {})
        .get("entity", {})
    )
    if not entity:
        raise RuntimeError("Spotify entity metadata was empty (playlist may be private).")

    cover = _extract_cover(entity)

    if kind == "track":
        artists = ", ".join(
            a.get("name", "") for a in entity.get("artists", []) if a.get("name")
        ) or entity.get("subtitle", "Unknown Artist")
        title = entity.get("name") or entity.get("title") or "Unknown Track"
        track = TrackInfo(
            id=entity_id,
            title=title,
            artist=artists,
            duration_ms=entity.get("duration"),
            cover_url=cover,
            spotify_url=f"https://open.spotify.com/track/{entity_id}",
        )
        return ResolveUrlResponse(kind="track", title=title, cover_url=cover, tracks=[track])

    title = entity.get("name") or entity.get("title") or f"Spotify {kind.title()}"
    tracks: list[TrackInfo] = []
    for idx, item in enumerate(entity.get("trackList", [])):
        uri = item.get("uri") or ""
        track_id = uri.split(":")[-1] if ":" in uri else f"{entity_id}_{idx}"
        track_title = item.get("title") or "Unknown Track"
        artist = item.get("subtitle") or "Unknown Artist"
        tracks.append(
            TrackInfo(
                id=track_id,
                title=track_title,
                artist=artist,
                duration_ms=item.get("duration"),
                cover_url=cover,
                spotify_url=f"https://open.spotify.com/track/{track_id}" if ":" in uri else None,
            )
        )

    if not tracks:
        raise RuntimeError("No tracks found in this Spotify link. Make sure the playlist is public.")

    return ResolveUrlResponse(kind=kind, title=title, cover_url=cover, tracks=tracks)


def _resolve_youtube_sync(url: str) -> ResolveUrlResponse:
    """Resolve a YouTube video or playlist URL into structured track metadata."""
    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": "in_playlist",
        "skip_download": True,
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url.strip(), download=False)
    if not info:
        raise RuntimeError("Could not extract metadata from YouTube URL.")

    entries = info.get("entries")
    if entries is not None:
        tracks: list[TrackInfo] = []
        cover = info.get("thumbnail")
        if not cover and info.get("thumbnails"):
            cover = info["thumbnails"][-1].get("url")
        for idx, item in enumerate(list(entries)[:100]):
            if not item:
                continue
            vid = item.get("id") or f"yt_{idx}"
            vurl = item.get("url") or f"https://www.youtube.com/watch?v={vid}"
            if not str(vurl).startswith("http"):
                vurl = f"https://www.youtube.com/watch?v={vid}"
            dur = item.get("duration")
            thumb = item.get("thumbnail")
            if not thumb and item.get("thumbnails"):
                thumb = item["thumbnails"][-1].get("url")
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
    watch_url = info.get("webpage_url") or url.strip()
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
    return ResolveUrlResponse(
        kind="track",
        title=title,
        cover_url=cover,
        tracks=[track],
    )


def _resolve_instagram_sync(url: str) -> ResolveUrlResponse:
    """Resolve a public Instagram Reel/Post/TV URL into structured track metadata."""
    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "skip_download": True,
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url.strip(), download=False)
    if not info:
        raise RuntimeError("Could not read Instagram metadata (post must be public).")
    if info.get("entries"):
        info = next((e for e in info["entries"] if e), info)
    ig_id = info.get("id") or "instagram"
    raw_title = (info.get("title") or info.get("description") or "Instagram Audio").strip()
    title = raw_title.splitlines()[0][:80] or "Instagram Reel"
    artist = info.get("uploader") or info.get("channel") or "Instagram"
    dur = info.get("duration")
    cover = info.get("thumbnail")
    track = TrackInfo(
        id=ig_id,
        title=title,
        artist=artist,
        duration_ms=int(dur * 1000) if dur else None,
        cover_url=cover,
        instagram_url=info.get("webpage_url") or url.strip(),
        source_type="instagram",
    )
    return ResolveUrlResponse(kind="track", title=title, cover_url=cover, tracks=[track])


async def resolve_spotify_url(url: str) -> ResolveUrlResponse:
    """Resolve a Spotify, YouTube, or public Instagram link into structured track metadata."""
    cleaned = url.strip()
    if YOUTUBE_URL_RE.search(cleaned):
        import asyncio
        return await asyncio.to_thread(_resolve_youtube_sync, cleaned)
    if INSTAGRAM_URL_RE.search(cleaned):
        import asyncio
        return await asyncio.to_thread(_resolve_instagram_sync, cleaned)

    match = SPOTIFY_URL_RE.search(cleaned)
    if not match:
        raise ValueError(
            "Invalid link. Paste a Spotify, YouTube, or public Instagram URL "
            "(e.g. open.spotify.com/track/..., youtube.com/..., instagram.com/reel/...)."
        )
    kind = match.group(1) or match.group(3)
    entity_id = match.group(2) or match.group(4)
    async with httpx.AsyncClient() as client:
        token = await _get_api_token(client)
        if token:
            try:
                return await _resolve_via_api(client, token, kind, entity_id)  # type: ignore[arg-type]
            except httpx.HTTPError:
                pass
        return await _resolve_via_embed(client, kind, entity_id)  # type: ignore[arg-type]
