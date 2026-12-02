# ADR 0002 — Local runtime substitutes for Phase 2

**Status:** accepted · 2026-12-03 · Orchestrator

## Context
The architecture specifies Postgres 16 + S3-compatible object storage + a headless-Chromium
thumbnail worker, deployed with docker-compose. The build host has **no Docker, no S3, no
Chromium**, and 5.8 GB RAM. Phase 2 must produce something that actually runs and can be tested
here, without discarding the production design.

## Decision
Keep every production interface; swap only the runtime behind it.

| Layer | Production (spec) | Local (this host) | Constraint |
|---|---|---|---|
| Database | PostgreSQL 16 | **native PostgreSQL 16** installed on 127.0.0.1:5432 | Same engine, same DDL — no code branch |
| Object storage | S3 / Cloudflare R2 | **filesystem driver**, selected by `STORAGE_DRIVER=fs` | One `StorageDriver` interface: `put/get/delete/publicUrl`; `s3` driver stubbed behind the same interface |
| Thumbnails | headless Chromium worker | **monogram fallback** (`STORAGE_DRIVER=fs`, `THUMBNAILS=off`) | `thumbnail_job` outbox + worker code path stays; when rendering is unavailable the UI uses the `CardMonogram` both specs already define |
| Deploy | docker-compose on a VM | `scripts/dev.sh` + two local processes | Compose file still authored for prod parity, not used locally |

Local DSN: `postgres://template_app:template_app_dev@127.0.0.1:5432/template_gallery`
(dev-only credentials; belongs in `.env.example`, never in production).

## Consequences
- Build and QA run against the real database and the real DDL — the highest-risk part of the spec
  is exercised, not mocked.
- Storage and thumbnailing are the only untested code paths; both are sealed behind interfaces with
  a documented production driver, and QA must report them as "not covered locally".
- No SQLite fork, no Postgres emulation. If a query needs an extension, install it — `pg_trgm` is
  already enabled.
