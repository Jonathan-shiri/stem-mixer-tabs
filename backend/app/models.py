from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field


StemName = Literal["vocals", "drums", "bass", "guitar", "piano", "other"]
MixerMode = Literal["generic", "flamenco"]
RhythmType = Literal["4/4", "3/4", "6/8", "12/8"]


class TrackInfo(BaseModel):
    """Metadata for a resolved Spotify/YouTube track or uploaded audio file."""

    id: str
    title: str
    artist: str = "Unknown Artist"
    album: Optional[str] = None
    duration_ms: Optional[int] = None
    cover_url: Optional[str] = None
    spotify_url: Optional[str] = None
    youtube_url: Optional[str] = None
    instagram_url: Optional[str] = None
    source_type: Literal["spotify", "youtube", "instagram", "upload"] = "spotify"


class ResolveUrlRequest(BaseModel):
    """Request payload for resolving a Spotify URL or URI."""

    url: str = Field(..., min_length=5)


class ResolveUrlResponse(BaseModel):
    """Resolved tracklist from a Spotify song, playlist, or album link."""

    kind: Literal["track", "playlist", "album"]
    title: str
    cover_url: Optional[str] = None
    tracks: list[TrackInfo]


class StemInfo(BaseModel):
    """Separated audio stem metadata and waveform preview peaks."""

    name: str
    label: str
    color: str
    url: str
    peaks: list[float] = Field(default_factory=list)


class MixerChannelConfig(BaseModel):
    """Persisted fader, pan, mute, solo, and pitch state for one stem."""

    volume: float = 1.0
    pan: float = 0.0
    muted: bool = False
    solo: bool = False
    pitch_semitones: int = 0


class MixerSettings(BaseModel):
    """Persisted mixer console and tempo settings for a processed track."""

    mode: MixerMode = "generic"
    channels: dict[str, MixerChannelConfig] = Field(default_factory=dict)
    target_bpm: Optional[float] = None
    pitch_semitones: int = 0


class JobStatus(BaseModel):
    """Processing status and outputs for a track separation job."""

    job_id: str
    status: Literal["queued", "downloading", "separating", "analyzing", "ready", "error"]
    progress: int = 0
    stage: str = "Queued"
    error: Optional[str] = None
    track: TrackInfo
    mode: MixerMode = "generic"
    rhythm: RhythmType = "4/4"
    rhythm_label: str = "4/4 (Common Time)"
    bpm: Optional[float] = None
    raw_bpm: Optional[float] = None
    beat_offset: float = 0.0
    duration: Optional[float] = None
    stems: list[StemInfo] = Field(default_factory=list)
    flamenco_stems: list[StemInfo] = Field(default_factory=list)
    has_guitar_tab: bool = False
    has_vocal_analysis: bool = False
    saved: bool = False
    mixer_settings: Optional[MixerSettings] = None


class ProcessTrackRequest(BaseModel):
    """Request to download/separate a resolved Spotify track."""

    track: TrackInfo
    mode: MixerMode = "generic"


class RhythmUpdateRequest(BaseModel):
    """Request to detect or override rhythm meter and recalibrate BPM."""

    rhythm: Literal["auto", "4/4", "3/4", "6/8", "12/8"] = "auto"
    mode: MixerMode = "generic"


class TabNote(BaseModel):
    """A single note mapped to a 6-string guitar fretboard."""

    time: float
    duration: float
    measure: int
    beat: float
    string: int = Field(..., ge=1, le=6, description="1 = high e, 6 = low E")
    fret: int = Field(..., ge=0, le=24)
    midi: int
    note_name: str
    velocity: float = 0.8


class TabMeasure(BaseModel):
    """One measure of guitar tablature."""

    index: int
    start_time: float
    end_time: float
    chord: Optional[str] = None
    notes: list[TabNote] = Field(default_factory=list)


class GuitarTabRequest(BaseModel):
    """Options for AI guitar tab generation."""

    tuning: Literal["standard", "drop_d"] = "standard"
    sensitivity: float = Field(default=0.45, ge=0.15, le=0.85)
    quantize_subdivision: Literal[8, 16] = 16
    mode: MixerMode = "generic"
    rhythm: Optional[RhythmType] = None
    bpm_override: Optional[float] = None


class GuitarTabResponse(BaseModel):
    """Generated guitar tablature in structured JSON and ASCII text."""

    job_id: str
    mode: MixerMode = "generic"
    tuning: str
    tuning_label: str
    bpm: float
    time_signature: str = "4/4"
    beats_per_measure: int = 4
    chords_used: list[str] = Field(default_factory=list)
    detected_scale: str = ""
    cadence: Optional[str] = None
    measures: list[TabMeasure]
    ascii_tab: str
    note_count: int


class VocalContourPoint(BaseModel):
    """Single timestamped singing pitch sample."""

    time: float
    hz: Optional[float] = None
    midi: Optional[float] = None
    note_name: Optional[str] = None
    cents: int = 0


class VocalNote(BaseModel):
    """Segmented sung note estimated from the vocal/cante stem."""

    time: float
    end_time: float
    duration: float
    measure: int
    midi: int
    note_name: str
    avg_hz: float
    cents_offset: int = 0
    vibrato_cents: int = 0
    confidence: float = 0.8


class VocalAnalysisRequest(BaseModel):
    """Options for singing pitch & note estimation."""

    mode: MixerMode = "generic"
    sensitivity: float = Field(default=0.5, ge=0.15, le=0.85)
    bpm_override: Optional[float] = None
    rhythm: Optional[RhythmType] = None


class VocalAnalysisResponse(BaseModel):
    """Estimated singing notes, pitch contour, vocal range, and scale."""

    job_id: str
    mode: MixerMode = "generic"
    bpm: float
    time_signature: str = "4/4"
    lowest_note: Optional[str] = None
    highest_note: Optional[str] = None
    dominant_notes: list[str] = Field(default_factory=list)
    detected_scale: str = ""
    note_count: int
    notes: list[VocalNote]
    contour: list[VocalContourPoint]
