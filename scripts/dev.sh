#!/usr/bin/env bash
# Local dev entrypoint: verifies Postgres, migrates, seeds an empty database, then
# starts the API (3000) and the Vite dev server (5173, proxying /api -> 3000).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  cp .env.example .env
  echo "Created .env from .env.example"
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

exec pnpm --parallel --filter api --filter web run dev
