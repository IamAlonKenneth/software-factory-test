# TASK — DEVOPS: deploy-ready bundle + operator runbook

## Context
The operator will run the first deployment themselves, on a host we do not have access to. They need
one artifact they can copy to a fresh VM and follow without guessing, and they need to know exactly
which checks can only be done on real infrastructure.

## Deliverable 1 — `scripts/build-bundle.sh`
A script that produces `dist/template-gallery-<shortsha>.tar.gz` containing:
- the source tree at HEAD via `git archive` (no `.git`, no `node_modules`, no `dist`, no `var/`)
- `deploy/**` (compose, Dockerfiles, Caddyfile, backup/restore, `.env.production.example`)
- `docs/DEPLOY.md`, `docs/INTEGRATION.md`, `RUNBOOK.md`, `STATE.md`
- a generated `MANIFEST.txt` with: git sha, build date, file count, and `sha256sum` of every payload
- a top-level `SHA256SUMS` file the operator can verify after `scp`

Requirements: `set -euo pipefail`, refuse to run on a dirty tree (or take `--dirty` and mark it in the
manifest), print the tarball path, size, and its own sha256. Must be re-runnable.

## Deliverable 2 — `RUNBOOK.md` (repo root)
Written for a competent operator who has never seen this repo. Sections, in order:

1. **Prerequisites** — VM size, OS, ports 80/443/22, a domain with an A record, Docker + compose
   plugin, `git` or `scp`, and what the operator must have in hand before starting.
2. **Transfer & verify** — `scp` the bundle, `sha256sum -c SHA256SUMS`, extract, confirm the sha.
3. **Configure** — `cp deploy/.env.production.example .env`; generate `SESSION_SECRET`,
   `ADMIN_PASSWORD`, `POSTGRES_PASSWORD`, `S3_*`/MinIO keys with the exact `openssl` commands; set
   `WEB_BASE_URL`, `PUBLIC_BASE_URL`, `CDN_BASE_URL`, `TRUST_PROXY=true`, `DOMAIN`; explain which
   values must **never** be the shipped defaults (startup fails closed — say so).
4. **First start** — `docker compose --profile selfhosted up -d --build`, what healthy looks like
   (`docker compose ps`, `/api/v1/health` → 200), and how long the first build takes.
5. **Seed / first template** — either `pnpm seed` in the api container or publish one via the SDK,
   with the exact command for each. Include where the API key is printed once.
6. **Verify the three things that cannot be tested off-host** — (a) TLS: `curl -I https://<domain>`,
   HSTS + a valid cert; (b) thumbnails: publish a template with `THUMBNAILS=on`, confirm a `.webp`
   lands under `/media/` and the card paints it; (c) object storage: `STORAGE_DRIVER=s3` with MinIO,
   publish, confirm the object exists in the bucket and the proxy cache writes there.
7. **Smoke checklist** — gallery loads, filters work, detail tabs render, publish via CLI works,
   replay is idempotent, admin login works, `/health` page green.
8. **Backup & restore drill** — run `backup.sh`, restore into a scratch DB with `--verify`, confirm
   row counts match. State the retention policy.
9. **Rollback** — pin the previous image tag and `docker compose up -d`; what to check after.
10. **Known limits at v1** — one admin, public reads, proxy limits are per-process (single replica),
    M4 login-lockout lever, history was rewritten once (a clone needs re-cloning, not pulling).

## Constraints
- Do not change `api/src/**` or `web/src/**`.
- Every command in the runbook must be copy-pasteable and match the real flags in `deploy/*.sh` and
  `compose.yaml`; if a command cannot be tested here, say so inline with `# untested locally`.
- Do not push.

## Delivery (required — your last action)

```bash
cat > /tmp/deliver.md <<'MSG'
**DEVOPS** — deploy bundle + runbook
Done: `scripts/build-bundle.sh` → `dist/template-gallery-<sha>.tar.gz` (size, sha256); `RUNBOOK.md` with 10 sections
Evidence: bundle file count, `sha256sum -c` result, `bash -n` clean, runbook flags cross-checked against backup.sh/restore.sh
Next: operator runs the runbook on their VM; three checks marked "untested locally" (TLS, thumbnails, S3)
MSG
hermes send --to discord:1577729281189089453 --file /tmp/deliver.md
```

## Definition of done
Paste: the bundle path/size/sha256, the manifest head, `sha256sum -c` output, and the list of commands
you marked `# untested locally`.
