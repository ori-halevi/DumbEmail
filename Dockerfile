# DumbEmail — monolithic Next.js app (UI + API + SQLite cache + IMAP/SMTP).
# Multi-stage: install deps + build the standalone server, then ship a slim
# runtime image. Build context is the repo root.
#
#   docker build -t dumbemail .
#   docker run --env-file .env -p 48213:48213 -v dumbemail_data:/app/data dumbemail
#
# Node 22 matches local dev; bookworm-slim is glibc so better-sqlite3's prebuilt
# Linux binary loads cleanly (build tools are present as a fallback).

# ── deps: install node_modules (with dev deps, needed to build) ───────────────
FROM node:22-bookworm-slim AS deps
WORKDIR /app
# Toolchain so better-sqlite3 can compile if no prebuilt binary matches.
# Retry up to 3x: an apt mirror dropping a connection mid-build is transient and
# passes on a retry - don't fail a whole deploy over it.
RUN for i in 1 2 3; do \
        apt-get update \
        && apt-get install -y --no-install-recommends python3 make g++ \
        && break; \
        if [ "$i" = 3 ]; then echo "apt failed after 3 attempts"; exit 1; fi; \
        echo "apt attempt $i failed, retrying in 5s..."; sleep 5; \
    done \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
# Make npm resilient to flaky registry connections, then retry the whole `npm ci`
# a few times - same transient-network reasoning as apt above.
RUN npm config set fetch-retries 5 \
    && npm config set fetch-retry-mintimeout 10000 \
    && npm config set fetch-retry-maxtimeout 60000 \
    && for i in 1 2 3; do \
        npm ci --no-audit --no-fund && break; \
        if [ "$i" = 3 ]; then echo "npm ci failed after 3 attempts"; exit 1; fi; \
        echo "npm ci attempt $i failed, retrying in 5s..."; sleep 5; \
    done

# ── builder: compile the Next.js standalone bundle ────────────────────────────
FROM node:22-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY . .
# Re-copy the clean Linux node_modules from `deps` AFTER `COPY . .`. If a stale or
# missing .dockerignore on the deploy target lets the host's node_modules leak into
# the build context, `COPY . .` would otherwise overwrite the Linux better-sqlite3
# binary with a non-Linux one ("invalid ELF header" at build/runtime). Copying deps
# last guarantees the native binary always matches the build platform.
COPY --from=deps /app/node_modules ./node_modules
# Next standalone needs a public/ dir to copy even when empty. Invoke the Next CLI
# through `node` directly (not the node_modules/.bin/next symlink) so the build
# never trips on a missing exec bit or a noexec build mount ("next: Permission
# denied") — node runs the CLI's JS as a plain argument.
RUN mkdir -p public && node node_modules/next/dist/bin/next build

# ── runner: minimal production image ──────────────────────────────────────────
FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=48213 \
    HOSTNAME=0.0.0.0 \
    DATABASE_PATH=/app/data/dumbemail.db

# Run as an unprivileged user; the data dir is owned by it and mounted as a volume.
RUN useradd --create-home --uid 10001 appuser

# Standalone server + its traced node_modules + the static/public assets.
COPY --from=builder --chown=appuser:appuser /app/.next/standalone ./
COPY --from=builder --chown=appuser:appuser /app/.next/static ./.next/static
COPY --from=builder --chown=appuser:appuser /app/public ./public
# Belt-and-suspenders: ensure better-sqlite3's native binary is present even if
# the standalone trace missed it (the one runtime native dependency).
COPY --from=builder --chown=appuser:appuser /app/node_modules/better-sqlite3 ./node_modules/better-sqlite3

# Persistent SQLite cache lives here (mounted volume in compose).
RUN mkdir -p /app/data && chown -R appuser:appuser /app/data
USER appuser

EXPOSE 48213
CMD ["node", "server.js"]
