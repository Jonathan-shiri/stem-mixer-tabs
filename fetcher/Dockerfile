FROM denoland/deno:bin AS deno-bin

FROM node:22-slim AS pot-builder
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/bgutil
RUN git clone --depth 1 https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git . \
  && cd server \
  && npm ci \
  && npx tsc

FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8765 \
    POT_BASE_URL=http://127.0.0.1:4416

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY --from=deno-bin /deno /usr/local/bin/deno
COPY --from=pot-builder /usr/local/bin/node /usr/local/bin/node
COPY --from=pot-builder /opt/bgutil/server/build /opt/bgutil/build
COPY --from=pot-builder /opt/bgutil/server/package.json /opt/bgutil/package.json
COPY --from=pot-builder /opt/bgutil/server/node_modules /opt/bgutil/node_modules

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY start.sh ./start.sh
RUN chmod +x ./start.sh

EXPOSE 8765

CMD ["./start.sh"]
