# STATE — Phases 1–3 complete, deployment pending operator review

**Updated:** 2026-12-03 · Orchestrator paused at the operator's request, before deployment.
**Nothing is in flight.** No kanban card is running; no dispatcher loop is running.

## Where the project stands

| Phase | What | Verdict |
|---|---|---|
| 1 | Architecture + UX specs | accepted (1,546 + 1,456 lines) |
| 2 | API + SPA built | QA 19/19, security gate APPROVED |
| 3 | Production readiness + producer SDK | QA **PASS**, security gate **APPROVED** |
| 4 | **Deploy** | **not started** — waiting on operator review |

**Published:** `main` @ `40cdc87`, verified SHA-to-sha on GitHub
(`IamAlonKenneth/software-factory-test`, currently **public**).

## It is running right now

`pnpm dev` is up in the background: API `:3000`, UI `http://127.0.0.1:5173`.
Health `200`, 28 templates in the gallery (mostly QA artifacts — see below).
To stop it: `pkill -f "tsx watch src/server.ts"; pkill -f "vite"`.
To restart: `cd ~/software-factory/projects/first-test-project && pnpm dev`.

Quick proof it works end to end (already executed):

```
template-gallery publish --file /tmp/welcome.html --slug closeout-welcome \
  --name "Closeout Welcome" --agent lifecycle-bot --category welcome --json
→ version 1, url http://127.0.0.1:5173/t/closeout-welcome
same command again → "replayed": true, still version 1
```

## Known-unfinished (do not mistake these for bugs)

1. **Never deployed.** `deploy/` (compose, 3 Dockerfiles, Caddy, backups) has been validated
   statically only — this host has no Docker daemon. First `docker compose up` is unproven.
2. **Thumbnails never rendered for real.** Pipeline tested with a fake renderer; Chromium exists only
   in `Dockerfile.worker`. Every card shows the monogram fallback here.
3. **S3 driver unexercised.** Only the filesystem driver has carried bytes.
4. **No RBAC.** One admin, public reads.
5. **Repo is public and contains `docs/specs/PHASE-2-SECURITY.md`** (exploit proofs). Operator decision
   pending: make private, or split the security docs out.
6. **Dev DB has QA noise** — ~28 templates from QA/SDK runs (`qa-p3r-*`, `sdk-it-*`, `closeout-welcome`).
   Clean before demoing:
   `psql "$DATABASE_URL" -c "delete from email_template where slug ~ '^(qa-|sdk-it-)';"`

## Gateway state

The `qa` and `devops` bot tokens were swapped on disk (verified: profile `qa` → bot **QA**,
`devops` → **DevOps**), but the running gateway predates the swap. **The operator will restart** so
the new identities take effect. No action needed from you here.

## If you pick this up next

1. Read `Tasks/PHASE-3-BRIEF.md` and `docs/decisions/0004-phase3.md` for the ratified decisions.
2. Phase 4 = deploy: provision the VM, `deploy/.env.production.example` → `.env`, `docker compose up`,
   then verify the three things this host could not: TLS via Caddy, Chromium thumbnails, real S3/R2.
3. Read the deploy-host list in `Security-Audits/PHASE-3-SECURITY.md` §Residual risk 5 before exposing
   it to the internet.
4. Push with the **devops** token only (it carries `Workflows: write`), via the recipe in the
   `software-factory-dispatch` skill, step 10.
