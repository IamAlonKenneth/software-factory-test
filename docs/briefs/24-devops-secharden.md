# TASK — DEVOPS: security hardening of the supply chain (M3 + C1 residue)

Source: `~/software-factory/vault/Security-Audits/PHASE-3-SECURITY.md` findings C1 and M3. The
Orchestrator already purged `qa/evidence/` from git history and added ignore rules; your job is to
make sure it cannot recur and that the worker image does not ship vulnerable dev dependencies.

## M3 (MEDIUM) — worker image ships devDependencies with critical advisories
`pnpm audit --prod` on the repo looks clean, but the worker image installs the full dependency tree,
including `vitest`/`tinypool` dev deps with critical advisories.

**Fix:**
- `deploy/Dockerfile.worker` and `deploy/Dockerfile.api`: install with `pnpm install --prod` (or
  `--frozen-lockfile --prod`) in the runtime stage; keep build tooling only in the builder stage.
- If Playwright must be a runtime dependency of the worker, install it explicitly in the runtime stage
  rather than by keeping the dev tree.
- Add a commented `RUN pnpm audit --prod --audit-level=high` gate? **No** — audit at build time needs
  network and will break offline builds. Instead: assert in CI (below) and document the check as a
  pre-release step in `docs/DEPLOY.md`.

## C1 residue — secrets must fail the build if they ever appear again
- Add a `secrets` job to `.github/workflows/ci.yml`: run `gitleaks detect --no-git --redact -v`
  (or trufflehog filesystem) over the working tree, pinned to a specific version, failing the job on
  any finding. Keep it fast and add it to the required checks.
- Add to `docs/DEPLOY.md` a short "Secret hygiene" section: keys only via env, never in evidence
  files, `qa/evidence/` is gitignored, rotate on suspicion, and the exact command to scan a repo.

## Verify
- `bash -n` on any script you touch.
- Show the Dockerfile diff proving the runtime stage no longer installs dev dependencies.
- Show the CI job YAML you added (and that the file still parses as YAML — `ruby -ryaml -e` works here).

## Constraints
Do not push. Do not modify `api/src/**` or `web/src/**`. Do not add `.env` files or real tokens.

## Definition of done
Paste the diff summary, the YAML parse result, and the list of what a deploy host must still verify
(the worker image build itself cannot run here).
