# RUNBOOK — first deployment of Template Gallery

You are deploying a single-VM installation of Template Gallery: a Caddy edge with automatic
TLS, a static SPA, a Fastify API that migrates its own Postgres schema at boot, a Chromium
thumbnail worker, and Postgres + MinIO as bundled infrastructure. Everything runs from one
Compose file, `deploy/compose.yaml`.

This runbook assumes you have **never seen this repository**. Every command is meant to be
copied verbatim after you replace the two bracketed values in §1. Where a step has been
executed by the people who wrote this runbook, the output shape is shown. Where it has not —
because the build host had no Docker daemon and no public DNS — the command is marked
`# untested locally`. Those markers are load-bearing: they tell you the first run on your VM
is the first run anywhere.

---

## 0. What was and was not verified before you got this bundle

| Step | Where it was proven |
|---|---|
| Bundle build, `sha256sum -c`, manifest, `--dirty` refusal, byte-reproducibility with `SOURCE_DATE_EPOCH` | factory host, real run (§2) |
| The §3 configuration block (secrets, DSN, fail-closed grep) | factory host, real run against a copy of the example file |
| Compose file structure / profiles / pinned tags | static review only — **no Docker daemon on the factory host** |
| `docker compose … up`, migrations, container health | **your VM** (`# untested locally`) |
| TLS + HSTS from Let's Encrypt | **your VM** (`# untested locally`) |
| Chromium thumbnail render | **your VM** (`# untested locally`) |
| S3/MinIO object storage round-trip | **your VM** (`# untested locally`) |
| Backup/restore drill (`backup.sh --verify`) | **your VM** (`# untested locally`) |

Budget **45–60 minutes** for a first run on a 2 vCPU VM, most of it the image build.

---

## 1. Prerequisites

### 1.1 The machine

| Item | Minimum | Notes |
|---|---|---|
| vCPU / RAM | 2 vCPU / 2 GB | Baseline with `THUMBNAILS=off`. |
| vCPU / RAM | 2 vCPU / 4 GB | Required if you want real thumbnails (`THUMBNAILS=on`); the worker's Chromium carries a 768 MB container limit and needs `shm_size: 512mb`. |
| Disk | 20 GB | Images ≈ 2.5 GB, Postgres + storage grow from there. |
| OS | Any Linux with Docker Engine 27+ and the Compose v2 plugin (≥ 2.24 — `required: false` in `depends_on` needs 2.20+, the pinned images assume 2.24+) | Ubuntu 22.04/24.04 LTS is the tested shape. |
| Inbound | **22, 80, 443** (and `443/udp` if you want HTTP/3) | 80 is mandatory: it serves the ACME HTTP challenge and the HTTP→HTTPS redirect. Nothing else is published — Postgres, MinIO and the API are internal to the Compose network. |
| Outbound | HTTPS to the Docker registry, MCR, and Let's Encrypt | Image pulls + certificate issuance. |
| DNS | An `A` record for your hostname pointing at the VM's public IP (`AAAA` too if you have IPv6) | Caddy requests a certificate for exactly `SITE_ADDRESS`. |

Verify Docker and the plugin before you touch anything:

```bash
docker version --format '{{.Server.Version}}'
docker compose version
```

### 1.2 What you must have in hand

1. The **domain** you will serve, and it must already resolve to this VM:
   `dig +short gallery.example.com` (replace with yours) must print the VM's IP.
2. An **ACME contact email** (certificate expiry notices).
3. A **password manager** — three generated secrets and one admin password are printed exactly
   once during §3. There is no password-reset flow (§10).
4. Somewhere **off this VM** for backups (`BACKUP_S3_URL`, or accept local-only and copy them
   yourself). Local-only backups die with the VM.
5. Client tooling: `openssl`, `curl`, `jq`, `sha256sum`, `tar` (all present on a normal Ubuntu
   server), plus `git`/`scp` for the transfer in §2.

Two packages are **not** on a stock VM and are needed later:

```bash
# untested locally (no apt on the factory host)
# Needed for §8 (backup/restore) and §6(c) (psql checks). Not needed for the stack itself.
sudo apt-get update && sudo apt-get install -y postgresql-client jq
```

`pnpm` is needed only if you choose the seed script or the local CLI in §5 — the Docker build
does not use it:

```bash
# untested locally
corepack enable && corepack prepare pnpm@12.15.0 --activate   # or: npm i -g pnpm
```

---

## 2. Transfer and verify

The bundle is two files: `template-gallery-<shortsha>.tar.gz` and `SHA256SUMS` beside it. Both
come from `dist/`.

On the machine that holds them:

```bash
ls -l template-gallery-*.tar.gz SHA256SUMS
cat SHA256SUMS                       # one line: <sha256>  template-gallery-<shortsha>.tar.gz
```

Copy both (same directory, or the filename in `SHA256SUMS` will not be found):

```bash
# untested locally (needs your two hosts)
scp template-gallery-*.tar.gz SHA256SUMS operator@<vm-ip>:/srv/
```

On the VM:

```bash
cd /srv
sha256sum -c SHA256SUMS
```

Expected: `template-gallery-<shortsha>.tar.gz: OK`. **Stop here if it is not OK** — re-copy, do
not retry the extract.

Extract and verify the payload as well (the tarball carries its own checksums):

```bash
tar -xzf template-gallery-*.tar.gz
cd template-gallery-*/
sha256sum -c SHA256SUMS        # every file: OK
head -14 MANIFEST.txt          # git_sha, build_date, file_count, dirty=no
grep -E '^[0-9a-f]{64}  ' MANIFEST.txt | sha256sum -c -
```

Then pin the release directory and read the SHA you are deploying:

```bash
cd /srv
sudo mv template-gallery-<shortsha> /srv/template-gallery   # use the real short sha
cd /srv/template-gallery
sed -n 's/^git_sha=//p;s/^git_short=//p;s/^dirty=//p' MANIFEST.txt
```

```
<40-char git sha>
<12-char short sha>
no
```

The `dirty=no` line matters: a `yes` means the bundle was built from uncommitted changes and is
not reproducible from any commit. If you see `yes`, ask for a clean rebuild.

> The bundle has **no `.git` directory** by design. Anything git-shaped later in this runbook
> (rollback in §9) works from tarballs, not from `git checkout`.

---

## 3. Configure

All configuration for the stack lives in **one** file: `deploy/.env.production`. It is read twice
by Compose — through `env_file:` inside each container, and through `--env-file` for variable
interpolation (`IMAGE_TAG`, `SITE_ADDRESS`, `MINIO_IMAGE`) — so keep passing it explicitly.

> The task brief that produced this runbook says `.env` at the repo root and a variable called
> `DOMAIN`. **Both are wrong for this tree**: the file is `deploy/.env.production` and the
> hostname variable is `SITE_ADDRESS`. Commands below use the real names.

### 3.1 Create the file and fill the secrets

This block generates every secret, writes it into the env file, and prints the admin password
once. Run it as a user that can write `/srv/template-gallery` (use `sudo -E` if needed, or
`chown` the directory to yourself first).

<!-- block:configure -->
```bash
cd /srv/template-gallery

cp deploy/.env.production.example deploy/.env.production
chmod 600 deploy/.env.production

# read a value out of the env file without sourcing it
envval() { sed -n "s/^$1=//p" deploy/.env.production | head -n 1; }
# set KEY=value, replacing the line if present
setenv() {
  local key=$1 value=$2
  if grep -qE "^${key}=" deploy/.env.production; then
    sed -i "s|^${key}=.*|${key}=${value}|" deploy/.env.production
  else
    printf '%s=%s\n' "$key" "$value" >>deploy/.env.production
  fi
}

# ---- replace these two ----
DOMAIN=gallery.example.com
ACME_EMAIL=ops@example.com
# --------------------------

SHORT=$(sed -n 's/^git_short=//p' MANIFEST.txt)
SESSION_SECRET=$(openssl rand -hex 32)
POSTGRES_PASSWORD=$(openssl rand -hex 32)
MINIO_ROOT_PASSWORD=$(openssl rand -hex 32)
ADMIN_PASSWORD=$(openssl rand -hex 16)

setenv SITE_ADDRESS "$DOMAIN"
setenv ACME_EMAIL "$ACME_EMAIL"
setenv IMAGE_TAG "$SHORT"                       # rollback anchor — never leave it at "local"
setenv POSTGRES_PASSWORD "$POSTGRES_PASSWORD"
setenv DATABASE_URL "postgres://template_app:${POSTGRES_PASSWORD}@postgres:5432/$(envval POSTGRES_DB)"
setenv MINIO_ROOT_PASSWORD "$MINIO_ROOT_PASSWORD"
setenv ADMIN_PASSWORD "$ADMIN_PASSWORD"
setenv SESSION_SECRET "$SESSION_SECRET"
setenv TRUST_PROXY true                         # required behind Caddy (§10, M4)
setenv WEB_BASE_URL "https://${DOMAIN}"
setenv PUBLIC_BASE_URL "https://${DOMAIN}/media"
setenv THUMBNAILS off                           # flip to on in §6(b) once the stack is green

printf '\n  ADMIN_PASSWORD=%s   <-- store this now, it is not shown again\n\n' "$ADMIN_PASSWORD"
```

All generated values are hex, so they are safe inside the DSN and inside `sed` — no URL-encoding
surprises if the password ever lands in a connection string.

### 3.2 Prove the file is complete (fails closed)

The API refuses to boot on an empty or published credential, so this check should pass *before*
you start anything. Both commands must print **nothing**:

<!-- block:configure-check -->
```bash
cd /srv/template-gallery
envval() { sed -n "s/^$1=//p" deploy/.env.production | head -n 1; }

echo "--- the two greps below must print nothing ---"
grep -nE '^(ADMIN_PASSWORD|SESSION_SECRET|POSTGRES_PASSWORD|MINIO_ROOT_PASSWORD)=$' deploy/.env.production || true
grep -nE '=(admin-dev-password|dev-only-session-secret-change-me-please)$' deploy/.env.production || true
echo "--- end ---"

# the DSN must carry exactly the Postgres password and database
[ "$(envval DATABASE_URL)" = "postgres://template_app:$(envval POSTGRES_PASSWORD)@postgres:5432/$(envval POSTGRES_DB)" ] \
  && echo "DSN ok" \
  || { echo "DSN MISMATCH: DATABASE_URL must embed POSTGRES_PASSWORD — fix it before starting"; exit 1; }

for k in SITE_ADDRESS ACME_EMAIL IMAGE_TAG WEB_BASE_URL PUBLIC_BASE_URL TRUST_PROXY THUMBNAILS STORAGE_DRIVER; do
  printf '%-16s %s\n' "$k" "$(envval "$k")"
done

[ "$(envval IMAGE_TAG)" != "local" ] \
  && echo "IMAGE_TAG pinned" \
  || { echo "IMAGE_TAG is still 'local' — rollback (§9) would be impossible"; exit 1; }
```

Expected: nothing between the two `---` markers, then `DSN ok`, eight `key value` lines with no
empty value, and `IMAGE_TAG pinned`. `IMAGE_TAG` must be the short sha from §2, not `local`.

### 3.3 What must never ship as the example value

The `.example` file is the template; the running values must all differ from it. The API treats
these as a hard failure, not a warning:

| Variable | If you leave it empty or use the example value |
|---|---|
| `ADMIN_PASSWORD` | API exits at boot: `ADMIN_PASSWORD is required. Set it to a unique value of at least 12 characters.` — or `ADMIN_PASSWORD is set to a value published in .env.example.` |
| `SESSION_SECRET` | same two errors; also anything shorter than 12 chars: `SESSION_SECRET must be at least 12 characters long.` |
| `POSTGRES_PASSWORD` | Postgres container refuses to initialise without a password; the DSN then fails authentication. |
| `MINIO_ROOT_PASSWORD` | MinIO will not start with an empty root password. |
| `WEB_BASE_URL` | API exits at boot in production: `WEB_BASE_URL is required in production. Set it to the web app origin, e.g. https://gallery.example.com.` |

That is deliberate (fail closed): a half-configured stack exits instead of running with a
well-known credential. `docker compose … logs api` is where you will see it.

### 3.4 Values that are environment-specific

| Variable | Set it to | Why |
|---|---|---|
| `SITE_ADDRESS` | your domain, **no scheme** (`gallery.example.com`) | Caddy requests a cert for this exact name. `:80` is a local-only smoke mode with no TLS/HSTS. |
| `WEB_BASE_URL` | `https://<domain>` | Publish responses return `<WEB_BASE_URL>/t/<slug>`. Never point this at `/media`. |
| `PUBLIC_BASE_URL` | `https://<domain>/media` | Stored assets (fs driver) are served by the API under `/media`. `/assets` belongs to the SPA build and must stay static. |
| `CDN_BASE_URL` | leave it alone for `fs` | Only read when `STORAGE_DRIVER=s3`. Then it must be the **public origin of the bucket** (R2/CDN host), not `/media` — see §6(c). |
| `IMAGE_TAG` | the release short sha | Tags `template-gallery-{api,web,worker}`. Leave it at `local` and every release overwrites the same tags, which makes §9 rollback impossible. |
| `TRUST_PROXY` | `true` | Without it every request looks like it came from Caddy, so the login bucket is global and the session audit trail records the proxy. |
| `THUMBNAILS` | `off` at first start | `on` without the worker's memory headroom means Chromium OOM-restarts. |

---

## 4. First start

```bash
# untested locally (no Docker daemon on the factory host)
cd /srv/template-gallery

# 3–6 minutes: pulls the pinned bases (the Playwright worker base is the big one)
docker compose -f deploy/compose.yaml --env-file deploy/.env.production \
  --profile selfhosted build --pull

# ~2 minutes on a 2 vCPU box. Compose orders it: postgres healthy -> api migrates
# and becomes healthy -> worker and caddy start. First build + start together: 8–15 min.
docker compose -f deploy/compose.yaml --env-file deploy/.env.production \
  --profile selfhosted up -d
```

Two notes that will save you an hour:

- The `-f deploy/compose.yaml` and `--env-file deploy/.env.production` are **not optional**. There
  is no default profile and no repo-root `compose.yaml`: a bare `docker compose up` starts
  nothing on purpose, so a half-configured deploy fails loudly instead of starting the API
  against a database that does not exist.
- `--build` is only needed when the source changed. `up -d` alone reuses the tagged images.

Watch the API complete its migrations:

```bash
# untested locally
docker compose -f deploy/compose.yaml logs -f api
```

Expected tail: a `schema_migrations` line per applied migration, then the Fastify listen line on
`0.0.0.0:3000`. Migrations are checksum-guarded and re-run on every start; a failed migration
exits non-zero and the container restarts rather than serving a half-migrated schema.

### What healthy looks like

```bash
# untested locally
docker compose -f deploy/compose.yaml --env-file deploy/.env.production ps
```

```
NAME                        IMAGE                                 SERVICE    STATUS
template-gallery-api-1      template-gallery-api:<shortsha>       api        Up 3 minutes (healthy)
template-gallery-caddy-1    caddy:2.10.0-alpine                   caddy      Up 2 minutes (healthy)
template-gallery-minio-1    quay.io/minio/minio:RELEASE.2025-…    minio      Up 3 minutes (healthy)
template-gallery-postgres-1 postgres:16.16-alpine                 postgres   Up 3 minutes (healthy)
template-gallery-web-1      template-gallery-web:<shortsha>       web        Up 3 minutes (healthy)
template-gallery-worker-1   template-gallery-worker:<shortsha>    worker     Up 2 minutes (healthy)
```

Every service must say `(healthy)`. The two readiness signals that matter:

```bash
# untested locally
curl -fsS "https://$(sed -n 's/^SITE_ADDRESS=//p' deploy/.env.production)/api/v1/health/live"
# {"status":"ok"}

curl -fsS "https://$(sed -n 's/^SITE_ADDRESS=//p' deploy/.env.production)/api/v1/health" | jq .
# {
#   "status": "ok",
#   "version": "1.0.0",
#   "checks": { "database": "ok", "object_storage": "ok" },
#   "time": "…"
# }
```

`/api/v1/health` answers **503** with `"status": "unavailable"` when Postgres or the storage
backend is unreachable. `/api/v1/health/live` deliberately checks nothing — it is the container
liveness probe and it stays 200 while the API process runs.

If TLS is not ready yet, the certs take a few seconds after Caddy starts; retry once before
debugging (`docker compose logs caddy | grep -i acme`).

---

## 5. Seed / first template

You need at least one template for the gallery to show anything. Pick **one** of the two routes.

### Route A — the seed script (bundled sample templates)

The seed needs `tsx` (a dev dependency, deliberately absent from the API image), so it runs on
the host against a temporarily loopback-published Postgres.

```bash
# untested locally
cd /srv/template-gallery
envval() { sed -n "s/^$1=//p" deploy/.env.production | head -n 1; }

# 1. publish Postgres on 127.0.0.1 only, for the duration of the seed
docker compose -f deploy/compose.yaml -f deploy/compose.seed.yaml \
  --env-file deploy/.env.production --profile selfhosted up -d postgres

# 2. seed from the host (needs node 20+ and pnpm)
pnpm install --frozen-lockfile
DATABASE_URL="postgres://template_app:$(envval POSTGRES_PASSWORD)@127.0.0.1:5432/$(envval POSTGRES_DB)" \
  pnpm seed

# 3. close the port again (the volume and its data stay)
docker compose -f deploy/compose.yaml -f deploy/compose.seed.yaml \
  --env-file deploy/.env.production --profile selfhosted stop postgres
```

Run it **once**. `pnpm seed` has no "already seeded" guard — a second run duplicates rows.
Never leave `compose.seed.yaml` active: it publishes the database on loopback.

### Route B — publish one template with the producer CLI

`@template-gallery/producer` is not on npm; build it from the bundle (no network, no Docker):

```bash
cd /srv/template-gallery
pnpm install --frozen-lockfile
pnpm --filter @template-gallery/producer build   # -> packages/producer/dist/cli.js
```

Mint an API key. The key is **shown exactly once** — here, in this response — and the server
stores only its hash. Either log in to `https://<domain>/login` and use **Admin → Keys**, or:

```bash
# untested locally (needs the running stack)
DOMAIN=$(sed -n 's/^SITE_ADDRESS=//p' deploy/.env.production)
ADMIN_PASSWORD=$(sed -n 's/^ADMIN_PASSWORD=//p' deploy/.env.production)

curl -sS -c /tmp/tg-cookies.txt -X POST "https://$DOMAIN/api/v1/auth/login" \
  -H 'content-type: application/json' \
  -d "{\"password\": \"$ADMIN_PASSWORD\"}"
# {"ok":true}

curl -sS -b /tmp/tg-cookies.txt -X POST "https://$DOMAIN/api/v1/keys" \
  -H 'content-type: application/json' \
  -d '{"source_agent":"lifecycle-bot"}' | tee /tmp/tg-key.json | jq -r .api_key
# tg_…                         <-- the ONLY time this value exists; store it now
```

Publish, then publish the same bytes again to prove idempotency:

```bash
# untested locally against a live API; the flags themselves are validated (--dry-run below)
cat > /tmp/welcome.html <<'HTML'
<!doctype html><html><head><title>Welcome to {{product}}</title></head>
<body><h1>Welcome, {{product}}</h1><p>This is your first template.</p></body></html>
HTML

export GALLERY_API_URL="https://$(sed -n 's/^SITE_ADDRESS=//p' deploy/.env.production)/api/v1"
export GALLERY_API_KEY="$(jq -r .api_key /tmp/tg-key.json)"

node packages/producer/dist/cli.js publish --file /tmp/welcome.html \
  --slug welcome-email --agent lifecycle-bot --name "Welcome Email" \
  --subject "Welcome to {{product}}" --category welcome --tag onboarding --json

# same command again: idempotent replay, no new version
node packages/producer/dist/cli.js publish --file /tmp/welcome.html \
  --slug welcome-email --agent lifecycle-bot --name "Welcome Email" \
  --subject "Welcome to {{product}}" --category welcome --tag onboarding --json
```

First call: `{"version":1, "replayed":false, "url":"https://<domain>/t/welcome-email", …}`.
Second call: `"replayed":true` and still `"version":1`. The CLI derives the idempotency key from
`sha256(html + "\n" + subject)`, so a dropped response can never create a duplicate version;
edit one byte of the HTML and you get version 2.

You can validate the whole command line without a running API — this is also the fastest way to
check your flags after an upgrade:

```bash
# local, no network
node packages/producer/dist/cli.js publish --file /tmp/welcome.html \
  --slug welcome-email --agent lifecycle-bot --dry-run --json
```

---

## 6. The three checks that cannot be tested off-host

Everything above can be reasoned about from the source tree. These three cannot: they depend on
a real certificate authority, real headless Chromium, and a real object store. **All commands in
this section are `# untested locally`** — the factories that produced this bundle had no Docker
daemon, no public DNS and no MinIO.

### 6(a) TLS, HSTS and the certificate

```bash
# untested locally
DOMAIN=$(sed -n 's/^SITE_ADDRESS=//p' /srv/template-gallery/deploy/.env.production)

# 1. the cert chain Caddy obtained (issuer must be Let's Encrypt, not a self-signed placeholder)
echo | openssl s_client -connect "$DOMAIN:443" -servername "$DOMAIN" 2>/dev/null \
  | openssl x509 -noout -issuer -subject -dates
# issuer=C=US, O=Let's Encrypt, CN=R11   (or E5/E6 — anything else is a failure)
# notBefore/notAfter must bracket today

# 2. HSTS on the SPA and on the API
curl -sSI "https://$DOMAIN" | grep -i '^strict-transport-security'
# strict-transport-security: max-age=15552000; includeSubDomains
curl -sSI "https://$DOMAIN/api/v1/health/live" | grep -i '^strict-transport-security'
# strict-transport-security: max-age=15552000; includeSubDomains   (helmet, API-owned)

# 3. plain HTTP redirects to HTTPS (the ACME challenge path is exempt, by design)
curl -sSI "http://$DOMAIN" | head -3
# HTTP/1.1 308 Permanent Redirect
# Location: https://gallery.example.com/

# 4. HTTP/2 or HTTP/3 is actually negotiated
curl -sS -o /dev/null -w '%{http_version}\n' "https://$DOMAIN/healthz"   # 2 (or 3 over UDP)
```

Pass criteria: a publicly trusted issuer, both HSTS headers present, a redirect from `http://`,
and an HTTP version of at least 2. If the certificate is `CN=localhost` or the curl call fails
the handshake, stop — Caddy did not get a certificate, almost always because DNS does not point
at this VM or port 80 is blocked (`docker compose -f deploy/compose.yaml logs caddy`).

### 6(b) Thumbnails (real Chromium, worker image)

The API never launches a browser. `THUMBNAILS=on` makes the API enqueue a `thumbnail_job` row at
publish time; the worker image (the only one with Playwright's Chromium) claims it, renders the
preview at 1200×900 with scripts and network access blocked, writes WebP to
`templates/<template_id>/versions/<version>/thumbnail.webp`, and clears the job.

```bash
# untested locally
cd /srv/template-gallery

# 1. turn it on and recreate both consumers of the setting
sed -i 's/^THUMBNAILS=.*/THUMBNAILS=on/' deploy/.env.production
docker compose -f deploy/compose.yaml --env-file deploy/.env.production \
  --profile selfhosted up -d --force-recreate api worker

# 2. publish something (route B in §5). Watch the worker pick the job up:
docker compose -f deploy/compose.yaml logs --tail 50 -f worker

# 3. the job drained and the object exists on the storage volume
docker compose -f deploy/compose.yaml exec postgres \
  psql -U template_app -d template_gallery -c \
  "select count(*) as pending_jobs from thumbnail_job"
#  pending_jobs
# --------------
#             0

docker compose -f deploy/compose.yaml exec api sh -c 'find /data/storage/templates -name "*.webp" -printf "%s %p\n"'
# 41230 /data/storage/templates/<template-id>/versions/1/thumbnail.webp

# 4. it is served through the API's /media route with the immutable cache header
TPL_ID=$(docker compose -f deploy/compose.yaml exec -T postgres \
  psql -U template_app -d template_gallery -tAc \
  "select id from email_template where slug = 'welcome-email'")
curl -sSI "https://$DOMAIN/media/templates/$TPL_ID/versions/1/thumbnail.webp"
# HTTP/2 200
# content-type: image/webp
# cache-control: public, max-age=31536000, immutable
```

Then in a browser: the gallery card must paint the rendered thumbnail. A monogram placeholder
instead means `email_template.thumbnail_state` is still null — check the worker logs for a
Chromium crash (usually OOM: raise the worker memory limit in `deploy/compose.yaml`, or grow the
VM to 4 GB).

`THUMBNAILS=on` with 2 GB of RAM is the number-one way to make this stack unstable. If the worker
restarts in a loop, set it back to `off` and `--force-recreate api worker` again; a publish with
thumbnails off succeeds with `thumbnail_url = null` and the UI falls back cleanly.

### 6(c) Object storage (S3 driver against MinIO)

The S3 driver is **implemented** (`api/src/storage/s3.ts`, commit `04855d1`) and every write path
— thumbnails and the image-proxy cache — goes through the same `storage.put`. It has never
carried a byte on real infrastructure. Expect this to be the most likely thing to need attention.

Two behaviours you must know before you flip the switch:

- The API answers **`501 not_implemented`** on `/media/*` when `STORAGE_DRIVER=s3`
  (`api/src/media.ts`). The bytes are in the bucket, so the bucket must be readable by a CDN or
  another public origin, and `CDN_BASE_URL` must point at it. `PUBLIC_BASE_URL` is only used for
  the `fs` driver's `/media` URLs.
- The bundled MinIO container publishes **no ports** (`expose` only), so with the bundled profile
  there is no public origin at v1. Check (c) therefore proves the **write path**; making a card
  paint from MinIO requires R2/Cloudflare or adding a proxy route, which this release does not
  ship. This is recorded in §10.

```bash
# untested locally
cd /srv/template-gallery

# 1. create the bucket first — nothing creates it for you, and readiness does a HeadBucket.
#    (console is reachable only through an SSH tunnel, port 9001 is not published)
ssh -N -L 9001:127.0.0.1:9001 operator@<vm-ip>   # from your laptop, keep it running
#    browse http://127.0.0.1:9001 , log in with MINIO_ROOT_USER / MINIO_ROOT_PASSWORD,
#    create bucket tg-assets-prod (match S3_BUCKET), keep it private.

# 2. point the API and worker at the bucket
sed -i 's/^STORAGE_DRIVER=.*/STORAGE_DRIVER=s3/' deploy/.env.production
sed -i 's|^CDN_BASE_URL=.*|CDN_BASE_URL=https://cdn.example.com|' deploy/.env.production
# S3_ENDPOINT / S3_BUCKET / S3_FORCE_PATH_STYLE / S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY
# are already in the example; S3_ACCESS_KEY_ID/SECRET must equal MINIO_ROOT_USER/PASSWORD
# unless you created a dedicated MinIO user (preferred).
docker compose -f deploy/compose.yaml --env-file deploy/.env.production \
  --profile selfhosted up -d --force-recreate api worker

# 3. readiness now exercises the bucket (HeadBucket), not the volume
curl -fsS "https://$DOMAIN/api/v1/health" | jq .checks
# { "database": "ok", "object_storage": "ok" }     <- "degraded" = wrong keys/bucket/endpoint

# 4. publish (route B), then confirm the object landed in the bucket
docker compose -f deploy/compose.yaml exec postgres \
  psql -U template_app -d template_gallery -tAc "select id from email_template where slug='welcome-email'"
# -> templates/<id>/versions/1/thumbnail.webp  must exist in the bucket (console: browse the bucket)

# 5. the proxy cache writes there too: request one external image through the proxy
curl -sS -o /dev/null -w '%{http_code}\n' \
  "https://$DOMAIN/api/v1/preview/image?url=https://example.com/favicon.ico"
# objects under assets/<sha256-of-bytes>. Confirm at least one key appears under assets/ in the bucket.
```

Pass criteria: `object_storage: "ok"` from readiness, a `templates/<id>/versions/<n>/thumbnail.webp`
key in the bucket after a publish, and at least one `assets/<sha256>` key after a proxy fetch.

Back on the fs driver (the v1 default) is one edit and a `--force-recreate api worker` away — the
volume still holds whatever was written before the switch, so a flip back is not destructive.

---

## 7. Smoke checklist

Run from anywhere with `curl` and `jq`. Each command prints what you should see in the comment.

```bash
# untested locally (needs the deployed stack)
DOMAIN=$(sed -n 's/^SITE_ADDRESS=//p' /srv/template-gallery/deploy/.env.production)

# gallery shell loads (SPA history fallback, not a 404)
curl -fsS "https://$DOMAIN/" | grep -q '<div id="root">' && echo "gallery: ok"
curl -fsS "https://$DOMAIN/does-not-exist" | grep -q '<div id="root">' && echo "spa fallback: ok"

# API reads through the edge
curl -fsS "https://$DOMAIN/api/v1/templates?limit=5" | jq '.data | length'   # >= 1
```

| # | Check | How | Pass looks like |
|---|---|---|---|
| 1 | Gallery loads | `curl -fsS https://$DOMAIN/ \| grep '<div id="root">'` | the SPA shell, no 404 |
| 2 | Filters work | `https://$DOMAIN/?q=welcome`, then `?category=welcome`, then `?sort=name` in a browser | result count changes, URL keeps the query |
| 3 | Detail tabs render | open `/t/welcome-email`, `/t/welcome-email/preview`, `/t/welcome-email/versions`, `/t/welcome-email/variables` | HTML / versions / variables panels paint; no blank tab |
| 4 | Publish via CLI | §5 route B, first call | `"replayed": false`, `"version": 1` |
| 5 | Replay is idempotent | same command again | `"replayed": true`, still `"version": 1` |
| 6 | Admin login works | `https://$DOMAIN/login` with `ADMIN_PASSWORD` | lands on the gallery, session cookie is `__Host-tg_…` and `Secure` |
| 7 | `/health` page green | `https://$DOMAIN/health` | both checks green, version + build visible |
| 8 | Rate limiting is per-client | 6 bad logins from one network | `429` after the 5th, and `/api/v1/health` still 200 from another network |

Check 8 is the one that catches a missing `TRUST_PROXY=true`: without it, the fifth failed login
from *anyone* locks the single admin out for 15 minutes (see §10).

---

## 8. Backup and restore drill

Do this **before** you need it. `deploy/backup.sh` writes a timestamped set under `BACKUP_ROOT`,
checksums it, and `deploy/backup.sh --verify` restores it into a scratch database and compares row
counts. Both need `psql`/`pg_dump`/`pg_restore` on the host (§1.2) and a loopback-published
Postgres (`compose.seed.yaml`), because nothing else is allowed to reach the database.

```bash
# untested locally
cd /srv/template-gallery
envval() { sed -n "s/^$1=//p" deploy/.env.production | head -n 1; }
export BACKUP_ROOT=/var/backups/template-gallery
sudo mkdir -p "$BACKUP_ROOT" && sudo chown "$USER" "$BACKUP_ROOT"

COMPOSE="docker compose -f deploy/compose.yaml -f deploy/compose.seed.yaml \
  --env-file deploy/.env.production --profile selfhosted"
$COMPOSE up -d postgres     # adds 127.0.0.1:5432 only

# 1. take a backup set
BACKUP_ROOT="$BACKUP_ROOT" \
DATABASE_URL="postgres://template_app:$(envval POSTGRES_PASSWORD)@127.0.0.1:5432/$(envval POSTGRES_DB)" \
STORAGE_DIR="$(docker volume inspect template-gallery_storage -f '{{.Mountpoint}}')" \
  ./deploy/backup.sh
# [backup] writing backup set /var/backups/template-gallery/20261203T101500Z
# [backup] database dump: 96K
# [backup] storage archive: 3 files
# [backup] done: /var/backups/template-gallery/20261203T101500Z

# 2. verify it (restores into tg_verify_<ts>_<pid>, compares rowcounts.tsv, drops the scratch DB)
BACKUP_ROOT="$BACKUP_ROOT" \
DATABASE_URL="postgres://template_app:$(envval POSTGRES_PASSWORD)@127.0.0.1:5432/$(envval POSTGRES_DB)" \
  ./deploy/backup.sh --verify
# [backup] verifying /var/backups/template-gallery/20261203T101500Z
# [backup] db.dump: OK
# [backup] storage archive OK (3 files)
# [backup] restoring into scratch database tg_verify_…
# [backup]   email_template: 12 rows (expected 12)
# [backup]   template_version: 12 rows (expected 12)
# [backup]   ingest_event: 12 rows (expected 12)
# [backup]   api_key: 1 rows (expected 1)
# [backup]   thumbnail_job: 0 rows (expected 0)
# [backup] verify OK

$COMPOSE stop postgres      # closes the port; data stays
```

`--verify` needs a role that can `CREATE DATABASE`. If the app role cannot, pass
`BACKUP_ADMIN_DATABASE_URL=<admin DSN>` instead of granting `CREATEDB` — otherwise the script
exits **3** and says so.

Restore into the live database (destructive — it drops and recreates every table, after taking a
safety dump):

```bash
# untested locally
cd /srv/template-gallery
envval() { sed -n "s/^$1=//p" deploy/.env.production | head -n 1; }
COMPOSE="docker compose -f deploy/compose.yaml -f deploy/compose.seed.yaml \
  --env-file deploy/.env.production --profile selfhosted"

$COMPOSE stop api worker                 # 1. no writers
$COMPOSE up -d postgres                  # 2. loopback window
BACKUP_ROOT=/var/backups/template-gallery \
DATABASE_URL="postgres://template_app:$(envval POSTGRES_PASSWORD)@127.0.0.1:5432/$(envval POSTGRES_DB)" \
STORAGE_DIR="$(docker volume inspect template-gallery_storage -f '{{.Mountpoint}}')" \
  ./deploy/restore.sh --from /var/backups/template-gallery/<timestamp> --confirm
$COMPOSE stop postgres                   # 3. close the port
docker compose -f deploy/compose.yaml --env-file deploy/.env.production \
  --profile selfhosted start api worker  # 4. migrations re-apply anything newer than the backup
curl -fsS "https://<domain>/api/v1/health" | jq .status
```

`--verify-only` checks the checksums without touching anything. `--force` skips the safety dump —
only when the current data is known worthless.

**Retention (what the script enforces, default from the example file):**

| What | Kept | Where |
|---|---|---|
| Daily sets | `RETENTION_DAILY=7` | `$BACKUP_ROOT/<UTC timestamp>/` |
| Weekly sets | `RETENTION_WEEKLY=4` | `$BACKUP_ROOT/weekly/<UTC timestamp>/`, hard-linked on Sundays (no extra disk) |
| Off-host copy | opt-in | `BACKUP_S3_URL=s3://…` — needs the `aws` CLI, uploaded after the local set is written |
| Pre-restore safety dumps | unbounded | `$BACKUP_ROOT/pre-restore/*.dump` — prune these yourself, the script does not |

Schedule it from cron on the VM and open the loopback port only for the duration of the run:

```cron
# /etc/cron.d/template-gallery-backup
15 2 * * * root cd /srv/template-gallery && set -a && . deploy/.env.production && set +a && \
  C="docker compose -f deploy/compose.yaml -f deploy/compose.seed.yaml --env-file deploy/.env.production --profile selfhosted" && \
  $C up -d postgres && \
  BACKUP_ROOT=/var/backups/template-gallery BACKUP_S3_URL="$BACKUP_S3_URL" \
  STORAGE_DIR="$(docker volume inspect template-gallery_storage -f '{{.Mountpoint}}')" \
  DATABASE_URL="postgres://template_app:${POSTGRES_PASSWORD}@127.0.0.1:5432/${POSTGRES_DB}" \
  ./deploy/backup.sh >>/var/log/tg-backup.log 2>&1 ; \
  $C stop postgres
```

---

## 9. Rollback

The rollback unit is the **image tag**, and images are tagged from `IMAGE_TAG`
(`template-gallery-api:${IMAGE_TAG:-local}`). That is why §3 sets it to the release short sha. If
`IMAGE_TAG` is still `local`, two releases share one tag and there is nothing to roll back to.

Keep the previous bundle directory on the VM — it costs a few hundred MB and is the rollback path:

```bash
# untested locally
# before upgrading:
sudo tar -xzf /srv/template-gallery-<new>.tar.gz -C /srv          # new tree
docker image inspect template-gallery-api:$(sed -n 's/^git_short=//p' /srv/template-gallery-<old>/MANIFEST.txt) >/dev/null \
  && echo "previous images still present"
```

Roll back to it:

```bash
# untested locally
cd /srv/template-gallery-<previous-sha>
IMAGE_TAG=$(sed -n 's/^git_short=//p' MANIFEST.txt) \
  docker compose -f deploy/compose.yaml --env-file deploy/.env.production --profile selfhosted up -d
# if the images were pruned, rebuild them from that tree (same tree = same code):
IMAGE_TAG=$(sed -n 's/^git_short=//p' MANIFEST.txt) \
  docker compose -f deploy/compose.yaml --env-file deploy/.env.production --profile selfhosted up -d --build
```

With a git clone instead of a bundle the equivalent is `git checkout <previous-sha>` followed by
the same two commands.

After any rollback, check all five:

```bash
# untested locally
docker compose -f deploy/compose.yaml --env-file deploy/.env.production ps      # every service healthy
curl -fsS "https://<domain>/api/v1/health" | jq .                               # status ok, both checks
curl -fsS "https://<domain>/api/v1/templates?limit=1" | jq '.data | length'     # 1
docker compose -f deploy/compose.yaml logs --tail 50 api | grep -i migrate      # no checksum mismatch
docker compose -f deploy/compose.yaml images                                    # api image tag = the sha you meant
```

Migrations are **forward-only**. A rolled-back image runs the `migrate.mjs` that ships with it,
skips applied migrations by checksum, and never undoes a newer schema — so an old image against a
new schema can fail on a missing/extra column. If it does, the previous image is not compatible
with the current schema and the correct move is backup → restore (§8), not another tag. And never
edit a migration that has been applied: startup aborts with a checksum error, which is the
designed behaviour.

---

## 10. Known limits at v1

Read these before you promise anything to a user.

1. **One admin, no RBAC.** A single `ADMIN_PASSWORD`, no users, no roles, no password-reset flow.
   Losing it means editing `ADMIN_PASSWORD` in `deploy/.env.production` and recreating `api`.
   Reads are public: anyone who can reach `/` can browse, filter and open templates without
   logging in. Writes need an API key; curation needs the admin session.
2. **Publishing always creates a `draft`.** `--status` is accepted but not sent in v1; activation
   is a curation step (admin PATCH), so a freshly published template is visible in the admin
   surfaces and listed only per curation rules.
3. **Proxy limits are per-process, so: one API replica.** The image-proxy rate limit, concurrency
   ceiling and URL memo all live in memory, as do the login-failure buckets. Two API containers
   would double every limit and give you two independent login buckets. Scale vertically, not
   horizontally, until a shared store lands.
4. **M4 — the login-lockout lever.** 5 failures per 15 minutes per client IP, plus a global
   ceiling of `LOGIN_GLOBAL_LIMIT_FAILURES=50` per 15 minutes. `TRUST_PROXY=true` is what makes
   the per-IP bucket real. If you do lock yourself out (or a global burst trips the ceiling), the
   counters are in process memory: `docker compose … up -d --force-recreate api` clears them. If
   every failed login in the logs shows the same IP, `TRUST_PROXY` is not `true`.
5. **Thumbnails cost memory.** Chromium only exists in the worker image; the worker's container is
   capped at 768 MB and needs `shm_size: 512mb`. 2 GB of RAM total is the floor, 4 GB is
   comfortable. With `THUMBNAILS=off` the gallery degrades to a monogram placeholder — that is a
   designed state, not a bug.
6. **Bundled MinIO has no public origin.** Ports 9000/9001 are `expose`-only, so with
   `STORAGE_DRIVER=s3` the API correctly answers 501 on `/media` and nothing serves the bucket to
   a browser. Publishing works and objects land in the bucket; *painting* them needs R2/Cloudflare
   (or your own proxy route in front of MinIO), which v1 does not ship. `fs` is the supported v1
   storage.
7. **History was rewritten once.** The repository history was rewritten during the security
   hardening pass. An existing clone must be **re-cloned**, not pulled — `git pull` will either
   fail or resurrect the old objects. This does not affect the bundle (it carries no `.git`).
8. **The bundle contains security documentation.** `docs/specs/` includes exploit proofs written
   for the security audit. It is source, not a payload: do not serve the extracted tree, the
   tarball, or the repo directory over HTTP from the VM. Only the Compose stack binds ports.
9. **The image proxy fetches arbitrary URLs by design.** It is unauthenticated and rate-limited per
   process; it blocks private address space and non-image content types, but it is an egress path.
   If that is not acceptable for your network, remove the `/api/v1/preview/image` route or put the
   VM behind a deny-by-default egress policy.
10. **No CDN, no WAF, no managed Postgres in the bundled profile.** Single VM, single point of
    failure, backups are your only recovery (§8). `--profile managed` exists for managed Postgres
    and R2, and is documented in `docs/DEPLOY.md`; it is not covered by this runbook.

---

### Where things are

| File | What |
|---|---|
| `deploy/compose.yaml` | The stack. No default profile — `--profile selfhosted` or `managed`. |
| `deploy/compose.seed.yaml` | One-off override: Postgres on `127.0.0.1:5432` for seed/backup/restore. |
| `deploy/.env.production` | Your secrets (never commit; `chmod 600`). |
| `deploy/.env.production.example` | The template every value above starts from. |
| `deploy/Caddyfile` | TLS, HSTS, security headers, `/api` and `/media` routing, SPA. |
| `deploy/backup.sh`, `deploy/restore.sh` | Backup/verify/restore (`--help` on both prints their env contracts). |
| `docs/DEPLOY.md` | Deeper reference: managed services, rotation, troubleshooting table. |
| `docs/INTEGRATION.md` | Producer SDK/CLI for the agent that publishes templates. |
| `MANIFEST.txt` | Provenance of exactly this bundle (sha, build date, per-file sha256). |
