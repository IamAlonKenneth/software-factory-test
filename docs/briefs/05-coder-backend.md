# TASK — CODER: Template Gallery backend (Phase 2, part 1 of 2)

## Role
You are CODER for the ALON Software Factory. You implement to spec. You do not redesign: the API
contract, data model, and security rules are already ratified and are binding.

## Mission
Build the **backend** of Template Gallery: a stateless Fastify API over PostgreSQL that ingests
email templates from agents idempotently and serves the read endpoints the gallery UI needs.

## Read first (all of them, in this order)
1. `docs/specs/PHASE-1-BRIEF.md` — canonical entity and field names.
2. `docs/specs/00-System-Architecture.md` — **§5 data model (DDL), §6 API contract, §7 ingestion
   and idempotency, §8 preview safety, §9 storage, §10 security.** These are binding, including
   field names, error codes, and the response envelope.
3. `docs/decisions/0002-local-runtime.md` — how storage and thumbnails are substituted locally.

## Hard environment facts (verified — do not fight them)
- Node **v26.12.1**, `pnpm` **12.15.0** available. No Docker. No Chromium. No S3.
- PostgreSQL 16 is running: `postgres://template_app:template_app_dev@127.0.0.1:5432/template_gallery`
  with `pg_trgm` already enabled. Do not start or reconfigure the cluster; it is managed outside
  your task. Verify with `psql "$DATABASE_URL" -c 'select 1'` before you build on it.
- 4 cores, 5.8 GB RAM. Keep the dependency tree lean — no framework you do not need.

## Repository layout (create exactly this)
```
package.json                 pnpm workspace root, scripts: dev, test, build, db:migrate, seed
pnpm-workspace.yaml
.env.example                 every var the app reads, dev defaults, no real secrets
api/
  package.json
  src/server.ts              listen() only
  src/app.ts                 buildApp(): Fastify instance with routes registered, exported for tests
  src/db.ts                  pg Pool + query helper
  src/auth.ts                API-key auth (sha256, X-Api-Key) + admin session cookie + its routes
  src/preview.ts             sanitizer wrapper producing preview_html
  src/storage/index.ts       StorageDriver interface + fs driver + s3 driver stub
  src/routes/templates.ts    POST /api/v1/templates, GET list, GET detail, GET versions, GET version, PATCH
  src/routes/health.ts       /api/v1/health, /api/v1/health/live
  migrations/0001_init.sql   the DDL from §5, verbatim in structure
  test/*.test.ts             vitest + app.inject()
scripts/migrate.mjs          applies migrations in order, records applied versions, idempotent
scripts/seed.ts              12 realistic templates across ≥4 categories and ≥3 source_agents
scripts/dev.sh               starts postgres if down, migrates, seeds if empty, runs api
```

## Functional requirements
1. **Ingest** — `POST /api/v1/templates` with `X-Api-Key` + `Idempotency-Key` (UUID).
   Upsert logical template by `slug`, append an immutable version, compute `content_hash` over
   `subject + "\n" + html` exactly as §7.3 states. Replay of the same key/hash returns the existing
   version with `200`; new content on an existing slug creates version N+1 with `201`; a slug race
   with conflicting content is `409`. Do it in one transaction with the locking strategy §7.3
   describes. Write an `ingest_event` row per accepted request.
2. **Read** — list with `q`, `category`, `tag` (repeatable, AND), `source_agent` (repeatable, OR),
   `status`, `sort` (`updated_at|created_at|name`), `page` (1-based, clamped), `size` (default 24,
   max 100, clamped). Envelope exactly `{ "data": [...], "page": { "number", "size", "total",
   "has_more" } }`. Detail returns `current_version` **plus** `preview_html` (sanitized) as a
   sibling of raw `html`. Versions list is cursor-paginated with `{ data, pagination: {
   next_cursor, has_more } }`.
3. **Curate** — `PATCH /api/v1/templates/{slug}` (admin session): name, description, category,
   tags, status only. Reject any attempt to change `html` or `slug` with `400 invalid_request`.
4. **Preview safety** — sanitize at ingest into `preview_html`: strip `<script>`, `<iframe>`,
   `<object>`, `<embed>`, `<form>`, event-handler attributes, `javascript:` URLs; keep inline
   styles, tables, and remote `<img>` (rewritten through the image proxy path if §8.3 requires it —
   if you skip the proxy, say so in your report and in `## Deviations`). Raw `html` is stored
   verbatim and never injected into the app document.
5. **Auth** — API keys: `X-Api-Key`, stored as sha256 hex + 8-char display prefix; seed exactly one
   key for `copy-agent` and print it to stdout **once** during `pnpm seed`. Admin: `ADMIN_PASSWORD`
   from env, `POST /api/v1/auth/login` issuing an HttpOnly, SameSite=Lax signed cookie;
   `PATCH` and `POST /api/v1/keys` require it. Unauthenticated write → `401`, authenticated
   non-admin → `403`, both in the §6.3 envelope.
6. **Errors** — one envelope `{ error: { code, message, request_id, details? } }` with the exact
   codes and statuses in §6.3. `X-Request-Id` echoed on every response.
7. **Health** — `/api/v1/health` pings DB and storage, `200`/`503`; `/health/live` is dependency-free.
8. **Seed** — 12 templates with real-ish email HTML (a table-based layout, inline styles, merge
   variables like `{{firstName}}`), varied statuses (≥2 draft, ≥1 archived), at least one with 3
   versions so history is non-trivial. Idempotent: re-running does not duplicate.

## Testing requirements (this is the definition of done, not a nice-to-have)
`pnpm test` must pass and must cover, at minimum:
- ingest creates template+version 1; replay of same `Idempotency-Key` returns `200` and **no** new row
- same slug + new content creates version 2 and flips `current_version`
- missing/invalid `Idempotency-Key` → `400`; missing/invalid API key → `401`
- list: pagination math (`total`, `has_more`, clamping of `page`/`size`), `q` search, `category`,
  `tag` AND, `source_agent` OR, `sort` by name ascending vs `updated_at` descending
- detail 404 code; versions cursor pagination
- `PATCH` metadata succeeds with session; without session `401`; `html` change rejected `400`
- sanitizer removes `<script>` and `onerror=` but preserves table markup and inline styles
- health returns `200` with dependencies up

## Hard constraints
- **Do not `git push`.** Commit locally with conventional commits (`feat:`, `test:`, `chore:`).
- Do not modify `docs/specs/**` or `docs/decisions/**`.
- Do not invent field names: `source_agent`, `preview_html`, `content_hash`, `template_id`,
  `current_version_id` are fixed.
- TypeScript strict mode on. No `any` in exported signatures.
- Keep it runnable: `pnpm install && pnpm db:migrate && pnpm seed && pnpm dev` must work from a
  clean checkout with only the `.env.example` values copied to `.env`.

## Definition of done
- `pnpm db:migrate`, `pnpm seed`, `pnpm test` all exit 0 — paste the real tail of each.
- The API answers a live `curl` on `POST` and `GET` — paste the actual response bodies.
- Reply with: files created, test count + result, the ingest curl and its response, any deviation
  from spec (each with a one-line reason), and line counts for `api/src`.
