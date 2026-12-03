# Deploying Template Gallery

Operator runbook for the single-VM Compose deployment (ADR 0004 D5). Everything
here is written for a host that has a Docker daemon; the repository's CI host does
not, which is why the artifacts are validated statically in CI instead.

- Topology: Caddy (TLS) → SPA + Fastify API → Postgres 16 / MinIO or managed
  Postgres + R2. One VM, no HA, no Kubernetes.
- Compose file: [`deploy/compose.yaml`](../deploy/compose.yaml)
- Environment template: [`deploy/.env.production.example`](../deploy/.env.production.example)

## Services and ports

| Service | Image | Container port | Host port | Notes |
|---|---|---|---|---|
| `caddy` | `caddy:2.10.0-alpine` | 80, 443, 443/udp | **80, 443, 443/udp** | Only published service. Terminates TLS, serves the SPA, proxies `/api/*`. |
| `web` | built from `Dockerfile.web` | — | none | Publishes the Vite build into the `webdist` volume, then idles. |
| `api` | built from `Dockerfile.api` | 3000 | none | Migrates, then serves. Reached only by Caddy. |
| `worker` | built from `Dockerfile.worker` | — | none | Only image with Chromium. Idle while `THUMBNAILS=off`. |
| `postgres` | `postgres:16.16-alpine` | 5432 | none | `selfhosted` profile only. |
| `minio` | `minio/minio:RELEASE.2025-09-07T16-13-09Z` (quay.io) | 9000, 9001 | none | `selfhosted` profile only. |

Volumes: `pgdata`, `minio`, `storage` (fs assets), `webdist` (built SPA),
`caddy_data` (certificates), `caddy_config`.

## Prerequisites

- A Linux VM with a Docker daemon (Docker 27+ / Compose v2.24+ — `required: false`
  on `depends_on` needs Compose 2.20+). 2 vCPU / 2 GB is the documented baseline;
  4 GB if you enable thumbnails (`THUMBNAILS=on`), because Chromium is the largest
  memory consumer in the stack.
- A DNS `A`/`AAAA` record for `SITE_ADDRESS` pointing at the VM.
- Inbound 80 and 443 open (80 is required for the ACME HTTP challenge and for
  the HTTP→HTTPS redirect). Nothing else needs to be public.
- Outbound HTTPS for image pulls and ACME.
- The repository checked out on the host (image builds run from the repo root).

## Files you will touch

| File | Committed? | Purpose |
|---|---|---|
| `deploy/.env.production` | **never** | Real secrets. `chmod 600`. |
| `deploy/.env.production.example` | yes | Template, empty secrets. |
| `deploy/Caddyfile` | yes | Edge config (TLS, headers, proxying). |
| `deploy/backup.sh`, `deploy/restore.sh` | yes | Backup/restore. |
| `deploy/compose.seed.yaml` | yes | Loopback-only Postgres port for one-off seeding/psql. |

---

## First deploy (bundled Postgres + MinIO)

```bash
# 1. Get the code
git clone <repo> /srv/template-gallery && cd /srv/template-gallery
git checkout <release-tag-or-sha>

# 2. Configuration
cp deploy/.env.production.example deploy/.env.production
chmod 600 deploy/.env.production
```

Edit `deploy/.env.production` and set at minimum:

```bash
# required, generate each with: openssl rand -hex 32
SESSION_SECRET=<openssl rand -hex 32>
ADMIN_PASSWORD=<a unique password, 12+ chars>
POSTGRES_PASSWORD=<openssl rand -hex 32>
MINIO_ROOT_PASSWORD=<openssl rand -hex 32>

# required, environment-specific
SITE_ADDRESS=gallery.example.com
ACME_EMAIL=ops@example.com
DATABASE_URL=postgres://template_app:<POSTGRES_PASSWORD>@postgres:5432/template_gallery
IMAGE_TAG=<git sha of this release>
```

The `DATABASE_URL` password must match `POSTGRES_PASSWORD` (URL-encode reserved
characters). `POSTGRES_*` only seeds the database on **first** boot — changing the
password later requires `ALTER ROLE` (see [Rotation](#rotating-secrets)).

```bash
# 3. Build (pulls pinned bases)
docker compose -f deploy/compose.yaml --env-file deploy/.env.production \
  --profile selfhosted build --pull

# 4. Start everything. Compose orders it: postgres healthy -> api migrates and
#    becomes healthy -> worker and caddy start.
docker compose -f deploy/compose.yaml --env-file deploy/.env.production \
  --profile selfhosted up -d

# 5. Watch the first boot
docker compose -f deploy/compose.yaml logs -f api
```

Note: `--env-file deploy/.env.production` is required for Compose *interpolation*
(`IMAGE_TAG`, `SITE_ADDRESS`); services also receive the same file through
`env_file:` at run time. A bare `docker compose up` with no `--profile` starts
nothing on purpose — there is no default profile.

Migrations run inside the `api` container on every start: `node api/migrate.mjs`
then `exec node api/dist/server.js`. They are idempotent and checksum-guarded
(`schema_migrations`); a failed migration exits non-zero and the container
restarts instead of serving a half-migrated schema.

### Seed once

The seed script (`pnpm seed`) needs `tsx`, which is a dev dependency and
deliberately absent from the API image. Run it from the checkout against a
temporary loopback port:

```bash
# publish postgres on 127.0.0.1 only
docker compose -f deploy/compose.yaml -f deploy/compose.seed.yaml \
  --env-file deploy/.env.production --profile selfhosted up -d postgres

# from the repo root, with the host-side DSN
pnpm install --frozen-lockfile
DATABASE_URL='postgres://template_app:<POSTGRES_PASSWORD>@127.0.0.1:5432/template_gallery' pnpm seed

# close the port again (volume and data stay)
docker compose -f deploy/compose.yaml -f deploy/compose.seed.yaml \
  --env-file deploy/.env.production --profile selfhosted stop postgres
```

Run it **once**. `scripts/dev.sh` skips seeding when `email_template` already has
rows; there is no separate guard in `pnpm seed`, so a second run duplicates data.

### Post-deploy verification

```bash
# liveness + readiness (readiness pings DB and object storage)
curl -fsS https://gallery.example.com/api/v1/health/live
curl -fsS https://gallery.example.com/api/v1/health | jq .

# TLS + HSTS + SPA headers
curl -sSI https://gallery.example.com | grep -iE 'strict-transport|content-security|x-frame|cache-control'
curl -sSI https://gallery.example.com/assets/ | head -5   # immutable caching

# API reachable through Caddy, and the SPA shell is served for an unknown route
curl -fsS https://gallery.example.com/api/v1/templates?limit=1 | jq '.data | length'
curl -fsS https://gallery.example.com/does-not-exist | grep -q '<div id="root">'

# containers and health
docker compose -f deploy/compose.yaml ps
```

Then, in a browser: log in at `https://gallery.example.com/` with
`ADMIN_PASSWORD`, mint an agent API key (Admin → Keys), and publish a template
with the curl example in the architecture spec §13.2.

---

## Managed services (`--profile managed`)

The managed profile starts `caddy`, `web`, `api`, `worker` and **not**
`postgres`/`minio` — the `depends_on: required: false` entries are skipped when
their profile is inactive.

```bash
# in deploy/.env.production
DATABASE_URL=postgres://user:pass@db.provider.example:5432/template_gallery?sslmode=require
STORAGE_DRIVER=s3
S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com
S3_BUCKET=tg-assets-prod
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
CDN_BASE_URL=https://cdn.example.com

docker compose -f deploy/compose.yaml --env-file deploy/.env.production \
  --profile managed up -d
```

Migrations still run at API start; the managed database needs a role that can
`CREATE TABLE`/`CREATE INDEX` on first deploy. The S3 driver is implemented
(`api/src/storage/s3.ts`) but has never carried bytes on real infrastructure — treat the first
switch as a pilot and work through `RUNBOOK.md` §6(c). With `STORAGE_DRIVER=s3` the API answers
`501` on `/media` and stored URLs come from `CDN_BASE_URL`, so the bucket needs a public origin.

## Stored assets (`/media`)

Stored assets (thumbnails, cached proxy images) are read by the API from
`STORAGE_DIR` and published under **`/media/*`**; `PUBLIC_BASE_URL` must therefore
end in `/media` (e.g. `https://gallery.example.com/media`). `deploy/Caddyfile`
proxies `/media/*` to `api:3000`; `/assets/*` stays the content-hashed Vite build
and serving the storage volume from it is not supported. No extra Compose volume
is needed — the `storage` volume is already mounted into `api` and `worker`.

The route sends `Cache-Control: public, max-age=31536000, immutable`,
`X-Content-Type-Options: nosniff` and `Cross-Origin-Resource-Policy: cross-origin`
(the preview iframe is `sandbox=""`, so its origin is opaque). With
`STORAGE_DRIVER=s3` the API answers `501 not_implemented`: expose the bucket with
a CDN and set `CDN_BASE_URL` (and, if you proxy the same origin, `PUBLIC_BASE_URL`)
to that origin.

A template's public **page** is not a stored asset. `POST /api/v1/templates`
returns `url = ${WEB_BASE_URL}/t/<slug>` — a SPA route — while `thumbnail_url`
stays on `PUBLIC_BASE_URL`. Set `WEB_BASE_URL` to the site origin (here
`https://gallery.example.com`, the same host as `SITE_ADDRESS`); it is required in
production and defaults to `http://127.0.0.1:5173` in development. Never point it
at `/media`.

## Configuration reference

| Variable | Required | Notes |
|---|---|---|
| `SITE_ADDRESS` | yes | Hostname Caddy requests a certificate for. `:80` only for local smoke tests. |
| `ACME_EMAIL` | recommended | ACME contact address. |
| `IMAGE_TAG` | yes | Pin for our images; used for rollback. |
| `DATABASE_URL` | yes | `postgres:5432` for bundled; provider DSN for managed. |
| `POSTGRES_USER/PASSWORD/DB` | bundled | Seed the container on first boot only. |
| `ADMIN_PASSWORD` | yes | ≥ 12 chars; the app refuses shipped/missing values. |
| `SESSION_SECRET` | yes | Signs the admin cookie; ≥ 12 chars, 32 random bytes. |
| `NODE_ENV` | yes | `production` (enables HSTS + `Secure`/`__Host-` cookies). |
| `HOST` / `PORT` | yes | `0.0.0.0` / `3000` in containers. |
| `STORAGE_DRIVER` / `STORAGE_DIR` | yes | `fs` + `/data/storage` for v1. |
| `PUBLIC_BASE_URL` | yes | Public origin for stored assets. Must end in `/media` — the API serves the storage volume there; `/assets` is the Vite build. |
| `WEB_BASE_URL` | yes (production) | Origin of the SPA; publish returns `${WEB_BASE_URL}/t/<slug>`. Defaults to `http://127.0.0.1:5173` in dev and startup fails in production without it. |
| `THUMBNAILS` | yes | `off` unless the worker has memory headroom. |
| `TRUST_PROXY` | yes | **`true` in Compose** — read the client address from Caddy's `X-Forwarded-For`; default `false` (local dev). |
| `PROXY_*`, `LOGIN_GLOBAL_LIMIT_FAILURES` | recommended | Image-proxy limits and the login global ceiling; defaults are sane, see [Image proxy limits](#image-proxy-limits). |
| `S3_*`, `CDN_BASE_URL`, `WORKER_POLL_MS` | s3 | Reserved for the S3 driver + worker. |
| `MINIO_ROOT_USER/PASSWORD` | bundled | MinIO admin credentials. |
| `BACKUP_ROOT`, `BACKUP_S3_URL`, `RETENTION_*` | backups | Read by the scripts, not by containers. |

## Trusted proxy (`TRUST_PROXY=true` is required behind Caddy)

`deploy/Caddyfile` sets `X-Forwarded-For`/`X-Forwarded-Proto`; Caddy has no
`trusted_proxies`, so it *replaces* a client-supplied `X-Forwarded-For` with the
address it observed. The API still must be told to read it, otherwise every
request is attributed to the proxy:

- `request.ip` is Caddy's container address, so the login throttle (5 failures /
  15 min, per IP) is one global bucket — one attacker can lock the admin out.
- `admin_session.ip_hash` records the proxy, making the audit trail useless.
- Request logs attribute all traffic to the proxy.

**The app reads `TRUST_PROXY` (default `false`). Set `TRUST_PROXY=true` in
`deploy/.env.production` — it is required for this topology.** When it is true the
client address comes from the right-most untrusted `X-Forwarded-For` hop, and the
per-IP login bucket plus `admin_session.ip_hash` use the real client. Local
development keeps the default `false`: the API port is directly reachable there,
so a client could otherwise spoof its own bucket.

Independently of `TRUST_PROXY`, logins also have a **global** failure ceiling
(`LOGIN_GLOBAL_LIMIT_FAILURES`, default 50 per 15 minutes). It is high enough that
a single operator never trips it; it only bounds a distributed brute force.

## Image proxy limits

`/api/v1/preview/image` is unauthenticated and fetches arbitrary images, so the
API enforces limits per process (all configurable, see `.env.example`):

| Variable | Default | Effect |
|---|---|---|
| `PROXY_RATE_LIMIT_PER_MINUTE` | 60 | Per-client-IP requests per minute on the proxy (429 past it, cache hits included). |
| `PROXY_MAX_CONCURRENCY` | 8 | Simultaneous outbound fetches; past it the route answers `503 service_unavailable` immediately (no queue, no storage write). |
| `PROXY_MEMO_MAX_ENTRIES` | 500 | Hard cap on the URL→sha256 memo (LRU, oldest evicted). |
| `PROXY_MEMO_TTL_MS` | 300000 | Memo entry lifetime. |
| `PROXY_CACHE_WRITES_PER_MINUTE` | 60 | New storage objects per minute; past it the image is still served but not cached, so a flood cannot fill the `storage` volume. |

Proxied images and `/media/*` assets are served with
`Content-Security-Policy: sandbox; default-src 'none'` and
`X-Content-Type-Options: nosniff`; `image/svg+xml` additionally carries
`Content-Disposition: attachment; filename="image.svg"`. That keeps them inert for
`<img>` consumers while making a top-level document view unable to run script at
the site origin — do not remove these headers at the edge.

## Known gaps

| Gap | Impact | Owner |
|---|---|---|
| `S3Storage` has never run against real infrastructure | the driver is implemented (`api/src/storage/s3.ts`, commit `04855d1`) and unit-tested with a fake client; the first real MinIO/R2 round-trip is unproven. `/media` returns `501` in this mode by design — the bucket needs a public origin. | ops / deploy (`RUNBOOK.md` §6(c)) |
| Thumbnail rendering has never run against a real browser | the worker (`api/dist/worker.js`) and Playwright/Chromium image are built and statically validated, but no render has been observed: the QA pipeline used a fake renderer. | ops / deploy (`RUNBOOK.md` §6(b)) |
| Worker image is only statically validated in CI | no Docker daemon on the CI host, so the `--prod` runtime tree and the Playwright/Chromium pairing are proven on the deploy host by the pre-release checks above; a broken build surfaces there | ops / deploy |
| MinIO image registry churn | MinIO stopped publishing community images to Docker Hub; the pinned tag lives on `quay.io` and some networks get 401 for anonymous pulls. Override `MINIO_IMAGE` with a verified mirror, or use the managed profile. | ops |
| Worker healthcheck is process-based | it proves the process exists, not that renders succeed; add a heartbeat endpoint | ops / deploy |

---

## Operating

```bash
# status
docker compose -f deploy/compose.yaml ps

# logs (JSON lines; jq for structure)
docker compose -f deploy/compose.yaml logs -f --since 15m api
docker compose -f deploy/compose.yaml logs --tail 200 caddy

# restart one service (config change)
docker compose -f deploy/compose.yaml --env-file deploy/.env.production \
  --profile selfhosted up -d --force-recreate api

# shell / psql inside the stack
docker compose -f deploy/compose.yaml exec api sh
docker compose -f deploy/compose.yaml exec postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c '\dt'

# MinIO console without exposing port 9001
ssh -N -L 9001:127.0.0.1:9001 <operator>@<vm>
# then browse http://127.0.0.1:9001
```

The API logs are structured (`pino`) with `request_id`, `method`, `path`,
`status`, `duration_ms`; API key values are redacted at the logger.

## Backups

`deploy/backup.sh` writes a timestamped set to `BACKUP_ROOT`:

```
$BACKUP_ROOT/<UTC timestamp>/db.dump        pg_dump -Fc (custom format)
$BACKUP_ROOT/<UTC timestamp>/storage.tar.gz fs storage snapshot (if non-empty)
$BACKUP_ROOT/<UTC timestamp>/rowcounts.tsv  counts for the five core tables
$BACKUP_ROOT/<UTC timestamp>/manifest.env   metadata used by --verify
$BACKUP_ROOT/<UTC timestamp>/SHA256SUMS
```

Daily sets are pruned to `RETENTION_DAILY` (7), Sunday sets are hard-linked into
`weekly/` and pruned to `RETENTION_WEEKLY` (4). If `BACKUP_S3_URL` is set and the
`aws` CLI exists, each set is also copied off-host — do that: local-only backups
die with the VM.

The bundled Postgres is not published to the host, and the script needs `psql`
plus the storage volume, so the supported invocation publishes the database on
loopback for the duration of the run (`compose.seed.yaml`), then closes it:

```bash
cd /srv/template-gallery
set -a && . deploy/.env.production && set +a

COMPOSE="docker compose -f deploy/compose.yaml -f deploy/compose.seed.yaml \
  --env-file deploy/.env.production --profile selfhosted"

$COMPOSE up -d postgres      # adds 127.0.0.1:5432 only

BACKUP_ROOT=/var/backups/template-gallery \
DATABASE_URL="postgres://template_app:${POSTGRES_PASSWORD}@127.0.0.1:5432/${POSTGRES_DB}" \
STORAGE_DIR="$(docker volume inspect template-gallery_storage -f '{{.Mountpoint}}')" \
  ./deploy/backup.sh

$COMPOSE stop postgres       # closes the port; data stays
```

Rediscovering the storage path: `docker volume inspect template-gallery_storage
-f '{{.Mountpoint}}'` (usually `/var/lib/docker/volumes/template-gallery_storage/_data`).

Nightly cron on the VM (`/etc/cron.d/template-gallery-backup`), wrapping the same
sequence so the port is only open while the dump runs:

```cron
# m h dom mon dow user command
15 2 * * * root cd /srv/template-gallery && set -a && . deploy/.env.production && set +a && \
  C="docker compose -f deploy/compose.yaml -f deploy/compose.seed.yaml --env-file deploy/.env.production --profile selfhosted" && \
  $C up -d postgres && \
  BACKUP_ROOT=/var/backups/template-gallery \
  STORAGE_DIR="$(docker volume inspect template-gallery_storage -f '{{.Mountpoint}}')" \
  DATABASE_URL="postgres://template_app:${POSTGRES_PASSWORD}@127.0.0.1:5432/${POSTGRES_DB}" \
  ./deploy/backup.sh >>/var/log/tg-backup.log 2>&1 ; \
  $C stop postgres
```

Fallback if you cannot publish the port (manual, no manifest/verify):

```bash
docker compose -f deploy/compose.yaml exec -T postgres \
  pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB" > /var/backups/tg-$(date -u +%Y%m%dT%H%M%SZ).dump
```

### Verify a backup (quarterly drill, ≤ 2 h)

`--verify` restores into a scratch database (`tg_verify_*`), compares row counts
against the manifest, checks the storage archive, then drops the scratch database.
It never touches the live database — but it needs a role with `CREATEDB`:

```bash
# same loopback window as the backup
COMPOSE="docker compose -f deploy/compose.yaml -f deploy/compose.seed.yaml \
  --env-file deploy/.env.production --profile selfhosted"
$COMPOSE up -d postgres

BACKUP_ROOT=/var/backups/template-gallery \
DATABASE_URL="postgres://template_app:${POSTGRES_PASSWORD}@127.0.0.1:5432/${POSTGRES_DB}" \
  ./deploy/backup.sh --verify
# or a specific set:
  ./deploy/backup.sh --verify /var/backups/template-gallery/20261203T021500Z

$COMPOSE stop postgres
```

If the app role lacks `CREATEDB`, set `BACKUP_ADMIN_DATABASE_URL` to an admin DSN
instead of granting it.

### Restore from backup

The restore drops and recreates every table. Stop the writers first.

```bash
cd /srv/template-gallery
COMPOSE="docker compose -f deploy/compose.yaml -f deploy/compose.seed.yaml \
  --env-file deploy/.env.production --profile selfhosted"

# 1. stop writers, open the loopback window
$COMPOSE stop api worker
$COMPOSE up -d postgres

# 2. restore (takes a safety dump of current data into $BACKUP_ROOT/pre-restore)
BACKUP_ROOT=/var/backups/template-gallery \
DATABASE_URL="postgres://template_app:${POSTGRES_PASSWORD}@127.0.0.1:5432/${POSTGRES_DB}" \
STORAGE_DIR="$(docker volume inspect template-gallery_storage -f '{{.Mountpoint}}')" \
  ./deploy/restore.sh --from /var/backups/template-gallery/20261203T021500Z --confirm

# 3. close the port and start again; migrations re-apply anything newer than the backup
$COMPOSE stop postgres
docker compose -f deploy/compose.yaml --env-file deploy/.env.production \
  --profile selfhosted start api worker

# 4. verify
curl -fsS https://gallery.example.com/api/v1/health | jq .
```

`--verify-only` checks checksums without restoring. `--force` skips the safety
dump — only when the current data is known worthless.

If the restore is from before the newest migration, starting the API re-applies
the missing migrations; that is expected and safe.

## Rotating secrets

### `SESSION_SECRET`

```bash
NEW=$(openssl rand -hex 32)
sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$NEW/" deploy/.env.production
docker compose -f deploy/compose.yaml --env-file deploy/.env.production \
  --profile selfhosted up -d --force-recreate api
# every admin session is invalid now (cookies fail signature verification);
# optionally prune dead rows:
docker compose -f deploy/compose.yaml exec postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c 'DELETE FROM admin_session WHERE expires_at < now()'
```

### `ADMIN_PASSWORD`

Same procedure: edit the value, force-recreate `api`. Existing sessions stay
valid until they expire (24 h) or are revoked; delete their rows or rotate
`SESSION_SECRET` to force a logout.

### Agent API keys (no downtime, 7-day overlap)

Keys are per-agent and stored hashed. Rotate by minting a new key for the same
`source_agent`, moving the agent over, then revoking the old one:

```bash
# with an admin session cookie (log in first; see /api/v1/auth/login)
curl -sS -b cookies.txt -X POST https://gallery.example.com/api/v1/keys \
  -H 'Content-Type: application/json' -d '{"source_agent":"my-agent"}' | jq .
# -> .api_key is shown exactly once

# after the agent has switched
curl -sS -b cookies.txt -X DELETE https://gallery.example.com/api/v1/keys/<id> -i
```

### Database password

```bash
docker compose -f deploy/compose.yaml exec postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -c "ALTER ROLE template_app WITH PASSWORD '<new>'"
# then update DATABASE_URL in deploy/.env.production and recreate api + worker
docker compose -f deploy/compose.yaml --env-file deploy/.env.production \
  --profile selfhosted up -d --force-recreate api worker
```

### MinIO root credentials

Update `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` in `deploy/.env.production`, then
`up -d --force-recreate minio` and rotate the `S3_ACCESS_KEY_ID`/`S3_ACCESS_KEY`
pair used by the app via the MinIO console (`mc admin user add` for a dedicated
user is preferred over reusing root).

### TLS certificates

Automatic. Caddy renews via ACME and stores state in `caddy_data`. If renewal
fails, ports 80/443 are the usual cause — check `docker compose logs caddy`.

## Pre-release checks (before tagging)

The image builds are offline-capable on purpose: no `RUN pnpm audit` gate, because
a registry outage must not break a rebuild. Audit the trees that actually ship,
from the repo root, before you tag:

```bash
# 1. Production dependency tree of the API image (and the rest of the workspace).
pnpm audit --prod --audit-level=high

# 2. The worker runtime tree. deploy/Dockerfile.worker promotes the pinned
#    Playwright devDependency into its production tree, so step 1 cannot see
#    it. Resolve the same tree in a throwaway copy and audit that:
work="$(mktemp -d)"
cp package.json pnpm-lock.yaml pnpm-workspace.yaml "$work"/
mkdir -p "$work/api" "$work/web" "$work/packages/producer"
cp api/package.json "$work/api/"
cp web/package.json "$work/web/"
cp packages/producer/package.json "$work/packages/producer/"
(
  cd "$work"
  pnpm install --frozen-lockfile --prod --filter api
  pnpm add --filter api --prod --save-prod --save-exact \
    playwright@1.55.1 --config.frozen-lockfile=false
  pnpm audit --prod --audit-level=high
)
```

Both audits run in CI (`audit (production trees)`); neither replaces a real
build. On a host with the image built, also prove the dev tree is gone:

```bash
docker run --rm --entrypoint sh template-gallery-worker:"$IMAGE_TAG" -c '
  set -e
  ! ls /app/node_modules/.pnpm | grep -qE "^(vitest|tinypool|typescript|tsx)@"
  node -p "require.resolve(\"playwright\")"'
```

Keep `PLAYWRIGHT_VERSION` identical in `.github/workflows/ci.yml`,
`api/package.json`, `deploy/Dockerfile.worker` and `deploy/compose.yaml`. CI's
`deploy artifacts` job fails the build if they drift; a mismatch otherwise shows
up at runtime as `Executable doesn't exist`, because the npm package and the
Chromium in the base image are versioned together.

## Secret hygiene

- **Environment only.** `SESSION_SECRET`, `ADMIN_PASSWORD`, `POSTGRES_PASSWORD`,
  `MINIO_ROOT_PASSWORD` and agent API keys live in `deploy/.env.production` on
  the host (mode `600`) or in the platform's secret store. They are never
  written into the repo, a Dockerfile, a Compose file, a test fixture or a doc.
- **Never in evidence.** QA/security evidence files, screenshots, request
  captures and logs must contain variable names, not expanded values. That is
  how C1 happened: `qa/evidence/` captured a live-format API key. The directory
  is gitignored and was purged from history — keep both.
- **Suspicion means rotation.** A value that appears in a file, a paste or a CI
  log is burned: rotate it first (see "Rotating secrets"), then look for its use.
- **Scan before you push.** CI runs two gitleaks passes on every push and pull
  request (`secret scan`): the working tree and the full git history. Run the
  same checks locally:

```bash
# install the pinned, checksum-verified binary once
GITLEAKS_VERSION=8.30.1
tarball="gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz"
base="https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}"
curl -sSfL -o "/tmp/${tarball}" "${base}/${tarball}"
curl -sSfL -o /tmp/gitleaks_checksums.txt \
  "${base}/gitleaks_${GITLEAKS_VERSION}_checksums.txt"
( cd /tmp && grep " ${tarball}$" gitleaks_checksums.txt | sha256sum -c - )
tar -xzf "/tmp/${tarball}" -C /tmp gitleaks
sudo install -m 0755 /tmp/gitleaks /usr/local/bin/gitleaks

# 1/2 the working tree (picks up .gitleaks.toml at the repo root)
gitleaks dir --redact -v .

# 2/2 the full git history of every ref (catches committed-then-deleted values)
gitleaks git --redact -v --log-opts="--all" .

# exactly what CI sees for the tree: tracked files only, in a throwaway copy
work="$(mktemp -d)"
git archive HEAD | tar -x -C "$work"
gitleaks dir --redact -v "$work"
```

`gitleaks dir` scans files, not history, and it includes gitignored paths. On a
developer machine that means `deploy/.env.production`/`.env` are reported — they
are real secrets on disk, so do **not** allowlist those paths; use the
`git archive` form for a CI-equivalent tree run. `gitleaks git` needs full
history locally (`git fetch --unshallow` in a shallow clone); CI checks out with
`fetch-depth: 0` for the same reason.

`.gitleaks.toml` allowlists only indirection (`$VAR` references) and
`Idempotency-Key` UUIDs, never material. `.gitleaksignore` holds five exact
`commit:path:rule:line` fingerprints for values that were verified to be
non-secrets: the self-describing QA fixture in `qa/api-matrix.sh` at `cc1c533`
(no DB row, no `key_prefix`, no audit mint, 401 from `authenticateApiKey`), the
old 36-character docs example it was copied from, and the synthetic
constant in the producer tests at `4621e4e` (it carries an
inline `gitleaks:allow` only from `c35dc01` onward). The QA fixture stays in
history **by decision, not oversight**: rewriting history for a value that never
authenticated buys nothing and breaks every clone. Each fingerprint is scoped to
one commit, file, rule and line, so a real key committed anywhere else — or any
new committed-then-deleted key — still fails the job. Never add a fingerprint
for a live credential: rotate it, purge it.

If a real value does surface: rotate it, remove it from the file, purge it from
history (`git filter-repo`), force-push, and have every clone re-cloned. A
rewrite in one clone is not a purge.

## Rollback

Images are tagged with `IMAGE_TAG` (set it to the git SHA at release time). A
rollback redeploys the previous tag:

```bash
cd /srv/template-gallery
git checkout <previous-sha>
IMAGE_TAG=<previous-sha> docker compose -f deploy/compose.yaml \
  --env-file deploy/.env.production --profile selfhosted build
IMAGE_TAG=<previous-sha> docker compose -f deploy/compose.yaml \
  --env-file deploy/.env.production --profile selfhosted up -d
```

Migrations are forward-only. A rolled-back image runs whatever `migrate.mjs`
ships with it; applied migrations are skipped by checksum, so an older image
never undoes a newer schema. If the previous release cannot work against the new
schema, restore the pre-deploy backup instead (backup + rollback, in that order).

**Never edit a migration that has been applied** — the checksum guard aborts
startup with a clear error, which is the intended behaviour.

## Troubleshooting

| Symptom | Likely cause | Check |
|---|---|---|
| `caddy` restarts, TLS errors | DNS not pointing at the VM, or 80/443 blocked | `docker compose logs caddy`, `dig +short $SITE_ADDRESS` |
| `api` exits at boot: `ADMIN_PASSWORD is required` | empty or placeholder secret | `deploy/.env.production`, ADR 0003 D3 guard |
| `api` unhealthy, readiness 503 | DB down, wrong `DATABASE_URL`, or storage dir not writable | `curl /api/v1/health`, `docker compose logs postgres` |
| `api` exits: `checksum mismatch` | an applied migration file was edited | restore the original file; never edit migrations |
| `worker` unhealthy | Chromium OOM, or `worker.js` missing (known gap) | `docker compose logs worker`, raise worker memory limit |
| SPA 404s after deploy | `web` has not republished the volume | `docker compose ps web`, `logs web` |
| login throttled for everyone | `trustProxy` missing (see above) | `docker compose logs api` — every entry shares the proxy IP |
| MinIO pull 401 | registry requires auth for community images | override `MINIO_IMAGE`, or use `--profile managed` |
