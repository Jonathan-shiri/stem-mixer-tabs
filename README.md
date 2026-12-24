# MusiMix — AI Stem Mixer & Flamenco Guitar Tab Studio

MusiMix lets you paste a **Spotify song or playlist link** (or upload any local MP3/WAV/FLAC/M4A file), split the audio into isolated stems in **Generic Mode** or **Flamenco Mode** (`Guitarra`, `Cante`, `Palmas`, `Cajón & Zapateado`, `Bajo`, `Jaleo`), adjust volume, pan, and **independent key per mix channel**, detect rhythm/compás (`4/4`, `3/4`, `6/8`, `12/8`) with accurate BPM, and transcribe guitar stems into **tabs, chords, Phrygian scales & Andalusian cadences**.

## Quick Start (Hidden Background Daemons)

Double-click **`start.bat`** or run from PowerShell/CMD:

```powershell
.\start.bat
```

Both the FastAPI backend (`http://127.0.0.1:8765`) and Vite frontend (`http://localhost:5173`) run silently in the background with no open terminal windows.

To stop both daemons cleanly:

```powershell
.\stop.bat
```

Logs are written to `logs\backend.out.log`, `logs\backend.err.log`, `logs\frontend.out.log`, and `logs\frontend.err.log`.
