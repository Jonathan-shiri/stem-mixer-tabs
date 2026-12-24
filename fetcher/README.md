# MusiMix Cloud Link Fetcher (Free Tier Ready)

Lightweight FastAPI + `yt-dlp` + `ffmpeg` + `nodejs` service (~100-150 MB RAM, no PyTorch/Demucs).
It resolves **YouTube**, **Spotify**, and public **Instagram** links and returns compact **192 kbps MP3** audio to your phone so your Samsung Galaxy A55 performs 100% of the AI stem separation, guitar tabs, and offline storage locally.

## Deploy Free on Render (No Credit Card Required)

1. Push this repository (or the `fetcher/` folder) to **GitHub**.
2. Sign in to [Render](https://render.com) with GitHub.
3. Click **New +** -> **Web Service** -> select your repo.
4. Configure manually (avoid paid add-ons/Blueprints):
   - **Root Directory:** `fetcher`
   - **Runtime / Language:** `Docker`
   - **Instance Type:** `Free` (`$0/month`, `512 MB RAM`)
   - **Health Check Path:** `/api/health`
5. Click **Create Web Service**.
6. Copy your Render URL (e.g. `https://musimix-fetcher.onrender.com`) and paste it into **Link / Server URL** inside the MusiMix Android app.

### Optional Environment Variables on Render
- `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET`: optional Spotify Web API credentials (falls back cleanly to public Spotify embed metadata without keys).
- `YTDLP_COOKIES_TXT` or `YTDLP_COOKIES_B64`: optional Netscape `cookies.txt` text (or base64-encoded cookies) if you hit datacenter IP bot checks on YouTube/Instagram.
