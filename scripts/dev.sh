#!/usr/bin/env bash
# Local dev entrypoint: verifies Postgres, migrates, seeds an empty database, then
# starts the API (3000) and the Vite dev server (5173, proxying /api -> 3000).
#
# SECURITY H2 / ADR 0003 D3: the app refuses shipped default credentials. This
# script keeps onboarding usable by generating a real SESSION_SECRET, but it will
# not invent an admin password — the operator must set one.
set -euo pipefail
cd "$(dirname "$0")/.."

DEFAULT_PASSWORD='admin-dev-password'
DEFAULT_SECRET='dev-only-session-secret-change-me-please'

if [ ! -f .env ]; then
  cp .env.example .env
  echo "Created .env from .env.example"
fi

env_value() {
  # Prints the last value for KEY in .env (empty when absent).
  awk -F= -v key="$1" '$1 == key { sub(/^[^=]*=/, ""); value = $0 } END { print value }' .env
}

set_env_value() {
  # Replaces (or appends) KEY=VALUE without printing the value.
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  awk -F= -v key="$key" -v value="$value" '
    $1 == key { print key "=" value; found = 1; next }
    { print }
    END { if (!found) print key "=" value }
  ' .env >"$tmp"
  mv "$tmp" .env
}

CURRENT_SECRET="$(env_value SESSION_SECRET)"
if [ -z "$CURRENT_SECRET" ] || [ "$CURRENT_SECRET" = "$DEFAULT_SECRET" ] || [ "${#CURRENT_SECRET}" -lt 12 ]; then
  if command -v openssl >/dev/null 2>&1; then
    NEW_SECRET="$(openssl rand -base64 48 | tr -d '\n')"
  else
    NEW_SECRET="$(node -p "require('crypto').randomBytes(48).toString('base64')")"
  fi
  set_env_value SESSION_SECRET "$NEW_SECRET"
  echo "Generated a random SESSION_SECRET in .env (dev only)."
fi

# P3-BUG-2: stored assets moved from /assets (which Caddy/Vite serve as the SPA
# build) to the API's /media route. Upgrade an .env that still has the old value.
CURRENT_PUBLIC_BASE="$(env_value PUBLIC_BASE_URL)"
case "$CURRENT_PUBLIC_BASE" in
  ''|*/assets)
    set_env_value PUBLIC_BASE_URL 'http://127.0.0.1:3000/media'
    echo "Set PUBLIC_BASE_URL to http://127.0.0.1:3000/media (stored assets are served under /media)."
    ;;
esac

CURRENT_PASSWORD="$(env_value ADMIN_PASSWORD)"
if [ -z "$CURRENT_PASSWORD" ] || [ "$CURRENT_PASSWORD" = "$DEFAULT_PASSWORD" ] || [ "${#CURRENT_PASSWORD}" -lt 12 ]; then
  cat >&2 <<'EOF'
ADMIN_PASSWORD in .env is missing, shorter than 12 characters, or still the
value shipped in .env.example. The API refuses to start with default credentials.

Set a unique password, then re-run `pnpm dev`:

  ADMIN_PASSWORD='choose-a-unique-password'
EOF
  exit 1
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

if command -v pg_isready >/dev/null 2>&1 && ! pg_isready -h 127.0.0.1 -p 5432 -q; then
  echo "Postgres not reachable on 127.0.0.1:5432; attempting to start the local cluster..."
  pg_ctlcluster 16 main start 2>/dev/null || service postgresql start 2>/dev/null || true
  sleep 1
fi

pnpm db:migrate

TEMPLATE_COUNT=$(psql "$DATABASE_URL" -tAc 'SELECT count(*) FROM email_template' 2>/dev/null || echo 0)
if [ "${TEMPLATE_COUNT:-0}" = "0" ]; then
  pnpm seed
else
  echo "Templates already present (${TEMPLATE_COUNT}); skipping seed."
fi

if [ "${THUMBNAILS:-off}" = "on" ]; then
  echo "THUMBNAILS=on — starting the thumbnail worker (needs Playwright's Chromium locally)."
  pnpm --filter api run worker &
  WORKER_PID=$!
  trap 'kill "$WORKER_PID" 2>/dev/null || true' EXIT INT TERM
else
  echo "THUMBNAILS=off — not starting the thumbnail worker."
fi

# Not `exec`: the trap above must survive long enough to stop the worker.
pnpm --parallel --filter api --filter web run dev
