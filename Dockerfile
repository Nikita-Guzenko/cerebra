FROM oven/bun:1-debian

WORKDIR /app

# Install runtime utilities needed for terminal/PTY sessions & healthchecks
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    bash \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock bunfig.toml ./
COPY patches ./patches
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=7317
ENV OVIS_STATE_DIR=/data

VOLUME ["/data"]
EXPOSE 7317

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:7317/api/health || exit 1

CMD ["bun", "run", "server/index.ts"]
