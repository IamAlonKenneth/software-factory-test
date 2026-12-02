# TASK — CODER: final Phase 2 fixes (BUG-7 + key revocation)

Two items close the phase. Everything else is verified green — do not refactor anything else.

## 1. BUG-7 (major, QA criterion 16) — a database restart kills the API

**Observed:** with the API running, stopping PostgreSQL terminates the Node process:
`throw er; // Unhandled 'error' event` / `error: terminating connection due to administrator command`.
`curl` then gets connection refused and `/health` cannot answer. Booting the API while the DB is
already down works correctly (`503`, `database: degraded`), so the failure is specifically an idle
pool client emitting `error` with no listener.

**Fix:**
- In `api/src/db.ts` (`createDb`), attach `pool.on('error', (err) => logger.warn(...))` so a dead
  backend is logged and the process survives. Do not swallow it silently.
- Ensure the next query after recovery succeeds without restarting the process (pg-pool discards
  dead clients; verify it does).
- `/api/v1/health` must return `503 {"checks":{"database":"degraded","object_storage":"ok"}}` while
  the DB is down, and `200` again after it comes back — no process restart in between.

**Test (required):** terminate backend connections while the pool is idle
(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`),
assert the process is still alive and a subsequent request returns a structured response rather than
crashing. If a test cannot survive a real DB stop, assert the pool error handler is registered and
the handler does not throw, and say so in your report.

**Acceptance:** paste the live sequence — API up, `pg_ctlcluster 16 main stop`, `curl /health` gives
`503` with `database: degraded`, `pg_ctlcluster 16 main start`, `curl /health` gives `200` — all
without restarting the API, plus the process PID before and after.

## 2. M5 (security, spec gap) — API keys cannot be revoked

Architecture §10 requires rotation and revocation; there is no endpoint. Add:
- `DELETE /api/v1/keys/{id}` — admin session only; sets the key `status = 'revoked'`
  (or `revoked_at`), writes an `audit_log` row `api_key.revoked`, returns `204`; `404 not_found`
  for an unknown id; idempotent (`204` on an already-revoked key).
- `GET /api/v1/keys` — admin session only; returns `{ data: [{ id, source_agent, key_prefix,
  status, created_at, last_used_at }] }` — **never** the hash or raw key.
- A revoked key must fail auth with `401 invalid_api_key` (not `unauthenticated`), and an
  ingest using it must not write anything.
- Tests: mint → publish works → revoke → publish is `401 invalid_api_key`; anonymous revoke is
  `401`; unknown id is `404`; list never leaks `key_hash`.

## Constraints
- Do not `git push`. Do not change the public read endpoints, the error envelope, or the preview
  sanitiser. Do not touch `docs/specs/**`.
- Keep the suite green and growing (currently 99 tests).

## Definition of done
- `pnpm test` and `pnpm build` exit 0; paste the tails.
- Paste the BUG-7 stop/start transcript with PIDs.
- Paste the revoke flow: publish `201` → revoke `204` → publish `401 invalid_api_key`.
- Reply with: what changed, new test count, and anything left undone with the reason.
