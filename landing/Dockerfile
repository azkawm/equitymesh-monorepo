# EquityMesh landing page: static export served by nginx (non-root, port 8080).
# Build from the repo root, since the landing is an npm workspace of the monorepo:
#   docker compose --profile landing up -d --build landing
# with the public URLs (or set them in .env next to docker-compose.yml):
#   SITE_URL=https://… LANDING_APP_URL=https://… docker compose --profile landing up -d --build landing
ARG NODE_VERSION=24

# --- static export ------------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS build
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /srv/app
# every workspace manifest, so `npm ci` can read the lockfile; only landing's deps are installed
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY bot/package.json bot/
COPY indexer/package.json indexer/
COPY feed/package.json feed/
COPY dashboard/package.json dashboard/
COPY landing/package.json landing/
RUN npm ci --no-audit --no-fund -w landing
COPY landing/ landing/
# baked into the static files at build time: the public domain, and where "Launch App" goes
# (both optional: unset = no canonical URL / "Coming soon")
ARG SITE_URL
ARG NEXT_PUBLIC_APP_URL
RUN SITE_URL="$SITE_URL" NEXT_PUBLIC_APP_URL="$NEXT_PUBLIC_APP_URL" npm run export -w landing

# --- runtime: just the files ----------------------------------------------------------------------
FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY landing/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /srv/app/landing/out /usr/share/nginx/html
EXPOSE 8080
