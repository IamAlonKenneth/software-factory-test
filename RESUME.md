# RESUME — Phase 3 in flight

**Stopped:** 2026-12-03, orchestrator restarted on operator request. Nothing was lost.

## State

| Card | Owner | Status |
|---|---|---|
| `t_14247b8c` ARCHITECT (P3) spec amendment | architect | **done** — Architecture doc 1,546 lines, §8.3 proxy contract, §13.4 SDK, §11 topology, `## Phase 3 Change Summary` |
| `t_967cf04d` DEVOPS deploy stack | devops | **done** — `deploy/` (compose, 3 Dockerfiles, Caddyfile, backup/restore, .env.production.example), `.github/workflows/ci.yml`, `docs/DEPLOY.md`. Verified: YAML parses, 6 services with healthchecks + selfhosted/managed profiles, `bash -n` clean, CI jobs = test/audit/deploy-config |
| `t_a8d0ee4e` CODER (P3-A) Fastify 5 + RR7 + image proxy | coder | **was running when stopped** — working tree has uncommitted changes in `api/**`, `.env.example`, `.gitignore`, `api/package.json` |
| `t_dde89a63` CODER (P3-B) S3 driver + thumbnail worker | coder | todo (parent: P3-A) |
| `t_58f039e8` CODER (P3-C) producer SDK + CLI | coder | todo (parent: P3-B) |
| `t_566dfadd` QA (P3) | qa | todo (parent: P3-C) |
| `t_5b7f4d54` SECURITY (P3) | security | todo (parent: QA) |

## First thing to do on resume

1. **Check the interrupted worker.** `hermes kanban show t_a8d0ee4e` — if it is still `running`, the
   process outlived the orchestrator and may have finished; if it is `ready`/`blocked`, it must be
   re-dispatched. The working tree was dirty at the cut, so **do not assume a clean state**: run
   `git status`, `pnpm test`, `pnpm build` before anything else, and let the card finish or re-run it.
2. Nothing is auto-dispatching: the loop was killed and `pgrep -f "kanban dispatch"` is empty. To
   continue the chain: `hermes kanban dispatch --max 1` and repeat as cards unlock, or run a bounded
   loop as before.
3. Notifications are already wired for all five P3 cards to Discord `1577729256593817691`.

## Environment facts that matter after a restart

- PostgreSQL 16 is a native service: `pg_ctlcluster 16 main start` if it is down.
  DSN `postgres://template_app:template_app_dev@127.0.0.1:5432/template_gallery`.
- No Docker, no Chromium, no S3 on this host — deploy and thumbnail paths are authorable, not
  runnable here.
- Orchestrator push is blocked by design; role profiles carry `GH_TOKEN`.
- Phase 2 evidence: `docs/specs/PHASE-2-QA.md`, `PHASE-2-SECURITY.md` (gate APPROVED).
