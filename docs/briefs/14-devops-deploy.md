# TASK — DEVOPS: deployable stack, CI, backups

## Role
You are DEVOPS. You own how this runs outside a laptop: container topology, TLS, migrations at
boot, backups, CI, and the runbook. You do not change application behaviour.

## Read first
- `docs/decisions/0004-phase3.md` (D5 = single VM + Compose + Caddy; managed Postgres/R2 swap)
- `docs/specs/00-System-Architecture.md` §9 (storage), §11 (deployment), §12 (observability)
- `package.json`, `api/package.json`, `web/package.json`, `scripts/migrate.mjs`, `scripts/dev.sh`

## Critical environment fact
**There is no Docker daemon on this host.** You cannot run `docker build` or `docker compose up`.
That is expected and not a reason to skip work: author the artifacts, validate everything that can
be validated statically (`python3 -c "import yaml,sys;yaml.safe_load(open(...))"`, `bash -n` for
scripts, `caddy validate` if a binary can be fetched, otherwise say so), and state exactly what
remains unverified. Do not claim a container ever started.

## Deliverables

**`deploy/compose.yaml`**
- Services: `caddy` (80/443), `web` (static build served by caddy or nginx), `api` (Node, 3000),
  `worker` (thumbnail worker, same image different entrypoint), `postgres` (16, volume, healthcheck),
  `minio` (S3-compatible, volume) — behind compose profiles so `--profile managed` drops
  postgres/minio for the managed-services swap.
- Every service: `restart: unless-stopped`, healthcheck, `depends_on` with `condition: service_healthy`
  where it matters, explicit `env_file`, no secrets baked into the image.
- `api` runs migrations before listening (`scripts/migrate.mjs` then `node dist/server.js`).
- Named volumes for `pgdata`, `minio`, `storage`. Resource limits sensible for a 2 GB VM.

**`deploy/Dockerfile.api`** — multi-stage: deps → build → runtime on `node:22-alpine`,
non-root user, `NODE_ENV=production`, only production deps in the final layer, `HEALTHCHECK`
hitting `/api/v1/health/live`.

**`deploy/Dockerfile.worker`** — the only image with Chromium (`mcr.microsoft.com/playwright`
base or `playwright install --with-deps chromium`), same code, different entrypoint, larger memory
limit documented.

**`deploy/Caddyfile`** — TLS, `X-Forwarded-For`/`X-Forwarded-Proto`, HSTS, compression, static
assets cached, `/api/*` proxied to `api:3000`, SPA fallback to `index.html`, and a documented
`TRUST_PROXY` implication for Fastify (the app must only trust the proxy's header — note the
setting the API needs and, if it does not exist, report it as a required change rather than adding it).

**`deploy/.env.production.example`** — every var, no real secrets, with a comment on which ones must
be generated (`openssl rand -hex 32`) and which are optional.

**`deploy/backup.sh` + `deploy/restore.sh`** — `pg_dump -Fc` + storage sync to a target dir or S3
bucket, timestamped, retention policy (keep 7 daily, 4 weekly), `set -euo pipefail`, a `--verify`
mode that restores into a scratch database and compares row counts. Both must pass `bash -n`.

**`.github/workflows/ci.yml`** — on push/PR: install (pnpm, cached), `pnpm db:migrate` +
`pnpm test` against a `postgres:16` service container, `pnpm build`, `pnpm audit --prod` (fail on
high/critical **in the production tree**), and a job that validates `docker compose config`.
Include the `TEST_DATABASE_URL` wiring the tests already expect.

**`docs/DEPLOY.md`** — the runbook: prerequisites, first deploy (clone → env → compose up →
migrate → seed-once), how to rotate `SESSION_SECRET` and API keys, how to read logs, how to restore
from backup (with the exact commands), what to check after deploy, and the rollback procedure
(image tag pinning).

## Constraints
- Do not modify `api/src/**` or `web/src/**`. If the app needs a config knob to work behind Caddy
  (trusted proxy, `X-Forwarded-*`), document it as a required follow-up and name the file.
- **Do not `git push`.**
- No secrets in any committed file; `.env.production.example` only.
- Pin image tags (`postgres:16.4-alpine`, `minio/minio:RELEASE.…`), never `latest`.

## Definition of done
- All files exist; paste the validation output you could actually run (`bash -n`, YAML parse,
  `caddy validate` if available) and a short "not verifiable here" list.
- Reply with: files created, the service/port table, the CI job list, and the exact unverified items.
