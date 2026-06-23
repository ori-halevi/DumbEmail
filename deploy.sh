#!/usr/bin/env bash
# DumbEmail — (re)deploy the prod stack on the home server.
#
#   bash deploy.sh           # build the app + start everything (app + cloudflared) + tail logs
#   bash deploy.sh app       # only the app service (skip the tunnel) — handy for first-boot testing
#
# NOTE: the compose services are `app` and `cloudflared` (this is a monolith — there
# is no `backend` service like in InfiDrive).
set -euo pipefail
cd "$(dirname "$0")"

COMPOSE="docker compose -f docker-compose.prod.yml"
SVC="${1:-}"   # optional single service: app | cloudflared (empty = all)

# The .env (app secrets + CLOUDFLARE_TUNNEL_TOKEN) must sit next to this file —
# compose reads it for both `env_file:` and ${...} interpolation.
if [ ! -f .env ]; then
  echo "✗ No .env in $(pwd). Create it from .env.example first (see docs/DEPLOY-SELFHOST.md)." >&2
  exit 1
fi

echo "▶ building${SVC:+ $SVC} ..."
$COMPOSE build $SVC

echo "▶ starting${SVC:+ $SVC} ..."
$COMPOSE up -d $SVC

echo "▶ status:"
$COMPOSE ps

echo "▶ logs (Ctrl+C stops tailing — the containers keep running):"
$COMPOSE logs -f $SVC
