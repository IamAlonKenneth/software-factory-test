# ALON Software Factory — Knowledge Vault

## Active Projects

### first-test-project — Template Gallery
**Repo:** `~/software-factory/projects/first-test-project` · GitHub `IamAlonKenneth/software-factory-test` (public)
**State:** Phase 1 (design) ✅ · Phase 2 (build) ✅ · Phase 3 (production readiness + producer SDK) ✅
**Run locally:** `cd ~/software-factory/projects/first-test-project && pnpm dev` → UI `:5173`, API `:3000`
**Publish from an agent:** `npx template-gallery publish --file out.html --slug welcome --agent lifecycle-bot`

| Artifact | Path | Status |
|---|---|---|
| Phase 1 brief (binding contract) | `Tasks/PHASE-1-BRIEF.md` | accepted |
| Phase 3 brief | `Tasks/PHASE-3-BRIEF.md` | accepted |
| System architecture | `Architecture/00-System-Architecture.md` | 1,546 lines, Phase 3 amendments |
| UI/UX flow | `UX-Specs/00-UX-Flow.md` | accepted, 1,456 lines |
| Phase 2 QA | `QA-Reports/PHASE-2-QA.md` | 19/19 after repair |
| Phase 3 QA | `QA-Reports/PHASE-3-QA.md` | **PASS** (2 minors fixed) |
| Phase 2 security | `Security-Audits/PHASE-2-SECURITY.md` | GATE APPROVED |
| Phase 3 security | `Security-Audits/PHASE-3-SECURITY.md` | **GATE APPROVED** after C1/H1/H2/M1/M2/M3 closed |

**Verified at Phase 3 close:** 327 tests (254 API, 25 web, 48 SDK + 1 skipped), build green,
`pnpm audit --prod` clean, CI 4/4 jobs green on the published SHA.

- Image proxy is the only outbound path: https-only, private/link-local/metadata refused, IP-pinned
  against DNS rebinding, 5 MB cap, content-addressed cache, per-IP + concurrency limits.
- Proxied SVG cannot execute as a document (`CSP: sandbox` + `Content-Disposition: attachment`).
- Publish is one command and idempotent by content hash; replay produces no new version.
- Stored assets served at `/media/*`; publish URLs derive from `WEB_BASE_URL`, not the asset base.
- Worker owns thumbnails (`THUMBNAILS=on`, Chromium in the worker image only; monogram fallback).
- Secrets: `qa/evidence/` purged from all history, gitleaks gate in CI, leaked keys revoked.

**Standing risks:** repository is public and contains `docs/specs/PHASE-2-SECURITY.md` (exploit
proofs) — decide visibility; M4 login global-lockout lever; proxy limits are per-process (single
replica today); deploy-host items (TLS, real S3, Chromium render) unverified on this host.

**Next (Phase 4 candidates):** make the repo private or split the security docs out; deploy to a VM
behind Caddy; RBAC/second admin; thumbnails in production; webhooks so the producing agent can react.

## Active Folders
- `Architecture/` — System designs, DB schemas, API contracts (`Architect`)
- `UX-Specs/` — User flows, wireframes, component specs (`UX`)
- `QA-Reports/` — Test verdicts and bug logs (`QA`)
- `Security-Audits/` — Pre-merge security gate reports (`Security`)
- `Tasks/` — Project briefs and sprint trackers (`Orchestrator`)
