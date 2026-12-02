# ALON Software Factory — Knowledge Vault

## Active Projects

### first-test-project — Template Gallery
**Repo:** `~/software-factory/projects/first-test-project` · GitHub `IamAlonKenneth/software-factory-test`
**State:** Phase 1 (design) complete · Phase 2 (build + QA + security) complete · Phase 3 not started
**Run locally:** `cd ~/software-factory/projects/first-test-project && pnpm dev` → UI `:5173`, API `:3000`

| Artifact | Path | Status |
|---|---|---|
| Phase 1 brief (binding contract) | `Tasks/PHASE-1-BRIEF.md` | accepted |
| System architecture | `Architecture/00-System-Architecture.md` | accepted, 1,354 lines |
| UI/UX flow | `UX-Specs/00-UX-Flow.md` | accepted, 1,456 lines |
| QA report | `QA-Reports/PHASE-2-QA.md` | 18/19 pass, BUG-7 fixed and re-verified |
| Security audit | `Security-Audits/PHASE-2-SECURITY.md` | **GATE APPROVED** |

**Verified at Phase 2 close:** 106 tests green (84 API + 22 web), production build 69 KB gz,
live ingest idempotency (201 → 200 replay, no new version), sanitizer strips scripts, `@import`,
and remote images, sandboxed preview is opaque, the API survives a database restart (same PID,
`503 degraded` → `200 ok`), and API-key revocation is enforced (`401 invalid_api_key`).

**Carried into Phase 3:** image proxy (ADR 0003 D2), Fastify 5 / React Router 7 upgrade (D4),
server-side thumbnails (needs Chromium), S3 driver, deploy topology, second-admin/RBAC.

## Active Folders
- `Architecture/` — System designs, DB schemas, API contracts (`Architect`)
- `UX-Specs/` — User flows, wireframes, component specs (`UX`)
- `QA-Reports/` — Test verdicts and bug logs (`QA`)
- `Security-Audits/` — Pre-merge security gate reports (`Security`)
- `Tasks/` — Project briefs and sprint trackers (`Orchestrator`)
