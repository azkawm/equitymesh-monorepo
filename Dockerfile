# EquityMesh backend: ONE image for the price feed, bot, indexer and API.
# Each docker-compose service runs a different command from it (see docker-compose.yml).
# Keys are never in the image: contracts/.env is mounted read-only at runtime.
ARG NODE_VERSION=24

# --- the team price feed (hafidabid/mock-oracle-multichain), pinned to a commit -------------------
FROM node:${NODE_VERSION}-bookworm-slim AS feed
ARG FEED_REPO=https://github.com/hafidabid/mock-oracle-multichain.git
ARG FEED_COMMIT=e9973ed4e9f6b1dc6bd71471589de783b672d7ca
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src/mock-oracle-multichain
RUN git init -q . && git fetch -q --depth 1 "$FEED_REPO" "$FEED_COMMIT" && git checkout -q FETCH_HEAD && rm -rf .git
RUN npm ci --no-audit --no-fund

# --- the monorepo: install (cached on lockfile), then build the dashboard app that serves /api -----
FROM node:${NODE_VERSION}-bookworm-slim AS app
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /srv/app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY bot/package.json bot/
COPY indexer/package.json indexer/
COPY feed/package.json feed/
COPY landing/package.json landing/
COPY dashboard/package.json dashboard/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run dashboard:build

# --- runtime ------------------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    FEED_DIR=/srv/mock-oracle-multichain \
    PATH=/srv/app/node_modules/.bin:$PATH
COPY --from=feed --chown=node:node /src/mock-oracle-multichain /srv/mock-oracle-multichain
COPY --from=app --chown=node:node /srv/app /srv/app
WORKDIR /srv/app
# mount points for the shared data volume (SQLite, feed state) and the bot's cycle log
RUN mkdir -p data bot/logs && chown node:node data bot/logs
USER node
CMD ["node", "--version"]
