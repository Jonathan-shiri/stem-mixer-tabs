#!/usr/bin/env sh
set -eu

# Start local bgutil Proof-of-Origin token HTTP server in the background
node /opt/bgutil/build/main.js --port 4416 >/tmp/bgutil.log 2>&1 &

# Give bgutil a moment to bind 127.0.0.1:4416 cleanly
sleep 1

exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-8765}"
