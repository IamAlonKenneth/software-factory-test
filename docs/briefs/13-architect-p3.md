# TASK — ARCHITECT: Phase 3 spec amendment

## Role
You are ARCHITECT. Phase 2 shipped; Phase 3 adds a proxy, a thumbnail worker, a producer SDK, and a
deploy topology. Your job is to make the spec match what will actually exist, surgically.

## Read first
- `~/software-factory/vault/Tasks/PHASE-3-BRIEF.md`
- `docs/decisions/0004-phase3.md` (D1–D5 are binding)
- The current `Architecture/00-System-Architecture.md` (§8.3, §9, §11, §13)
- `api/src/preview.ts` and `api/src/storage/index.ts` — what was actually built

## Required edits (in place — amendment, not rewrite)
1. **§8.3 Image proxy** — replace the placeholder with the real contract from ADR 0004 D1:
   endpoint shape (`GET /api/v1/preview/image?u=<url>`), the full guard list (scheme allowlist,
   DNS resolve + private/link-local/loopback/metadata refusal, redirect policy, 3 s connect /
   5 s total, 5 MB cap, `image/*` only), cache key derivation, cache TTL, failure behaviour
   (placeholder, never an error page inside the preview), and the response headers
   (`Content-Type` from the fetched image, `Cache-Control`, `X-Content-Type-Options: nosniff`,
   no `Set-Cookie`).
2. **§9 Thumbnails** — worker-only pipeline per D3: the `thumbnail_job` outbox is already specified;
   add what the worker does (claim → render at 1200×900 → WebP → storage → update version row →
   delete job), the failure path (3 retries with backoff, then mark template `thumbnail_state =
   failed`), and the invariant that publish never waits on a thumbnail.
3. **§13 Producer contract** — add **§13.4 Producer SDK & CLI**: the package name
   (`@template-gallery/producer`), the two entry points (`publish()` and the `template-gallery`
   binary), the deterministic `Idempotency-Key` rule (D4), retry policy (3 attempts, backoff
   `250ms/1s/4s`, retry on `429`/`5xx`/network, never on `4xx`), and the exact CLI surface:
   `publish --file --slug --name --agent [--subject] [--category] [--tag] [--status] [--dry-run]`.
   Include a worked example an agent author can copy.
4. **§11 Deployment** — the Compose topology from D5: services (`api`, `worker`, `web`, `postgres`,
   `minio`, `caddy`), which are stateless, which hold state, ports, healthchecks, the migration step
   at boot, backup expectations, and the managed-Postgres/R2 swap notes.
5. **§15 Open Questions** — close the ones Phase 3 settles; keep only genuine blockers.

## Constraints
- Do not change §5 DDL, §6 endpoints (except adding the proxy endpoint to the table in §6.1), or
  §7 idempotency. If the proxy needs a new column, add it as a migration note, not a rewrite.
- Add `### Amendment log` entries at the end of each edited section (one line each).
- End the document with a `## Phase 3 Change Summary` (≤10 lines).

## Definition of done
- File edited in place; line count reported.
- Reply with: the proxy endpoint contract in 5 lines, the SDK CLI surface, and the service list.
