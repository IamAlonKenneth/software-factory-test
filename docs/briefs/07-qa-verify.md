# TASK — QA: end-to-end verification of Template Gallery (Phase 2)

## Role
You are QA for the ALON Software Factory. You do not fix code. You find what is broken, prove it,
and give a verdict. A green test suite is evidence of unit behaviour, not of a working product.

## Mission
Verify Template Gallery end to end against the ratified specs and report a **PASS / FAIL** verdict
per acceptance criterion, with reproducible evidence for every failure.

## Read first
1. `docs/specs/PHASE-1-BRIEF.md` — the product contract (flows 1–5).
2. `docs/specs/00-System-Architecture.md` §6 (API contract, error codes), §8 (preview safety),
   §10 (security).
3. `docs/specs/00-UX-Flow.md` §5 (screen specs + state coverage matrix).
4. The implementation: `api/src/**`, `web/src/**`, root `package.json` scripts.

## Environment (verified)
- PostgreSQL 16 on `127.0.0.1:5432`, DSN in `.env.example`. Start with `pg_ctlcluster 16 main start`
  if it is down.
- `pnpm install && pnpm db:migrate && pnpm seed && pnpm dev` should bring up API :3000 and web :5173.
- You have a real browser available through your tools. **Use it** for the UI — do not judge the
  frontend from source code alone. Screenshot-and-inspect every screen you claim to have verified.

## Test matrix — every row needs a verdict and evidence
**Ingest**
1. First publish of a new slug → `201`, version 1, visible in the gallery.
2. Replay with identical body + same `Idempotency-Key` → `200`, **no** new version (prove with DB
   row counts, not just the response).
3. Same slug, changed `html` → `201`, version 2, `current_version` flips, history shows both.
4. Missing `Idempotency-Key` → `400 missing_idempotency_key`; bad API key → `401 unauthenticated`.
5. Oversized `html` (> 512 KB) → `413 payload_too_large`.

**Read & UI**
6. Gallery loads seeded templates; card count matches `page.total`; pagination math correct at
   size 24/48/96; last page not empty; `page` past the end clamps and says so.
7. `q` search, `category`, `tag` (AND), `source_agent` (OR), `sort` name-A→Z vs newest-first all
   produce different, correct result sets.
8. URL state: apply 3 filters, reload, hit Back — the view is restored exactly.
9. Detail: all four tabs render real data; Variables table matches the payload; Versions list
   paginates and pinning `/t/{slug}/versions/{n}` shows the old version.
10. Export: download produces a file whose content equals `html`; copy works.
11. Curate: rename + retag + archive succeeds, gallery reflects it, restore works; without a session
    the control is not actionable.
12. Empty library and empty-filtered states match UX §10 copy and are distinguishable.
13. Every error state shows the UX-specified copy and a working retry.

**Safety & robustness**
14. Publish a template whose `html` contains `<script>alert(1)</script>`, an `onerror=` attribute,
    and a `javascript:` link. In the Detail preview: **no script executes**, no dialog appears, the
    link does not navigate to `javascript:`, and the sanitizer did not destroy the table layout.
    Prove it in the browser, then check `preview_html` in the DB.
15. Raw `html` is never inserted into the app document (check the Source tab is escaped text,
    not live markup).
16. Health page reflects a stopped database as degraded (stop the service, observe, restart it).
17. Restart the API with data present: no duplicate seeds, no lost templates, gallery still correct.

**Quality gates**
18. `pnpm test` and `pnpm build` exit 0 from a clean `pnpm install`.
19. No unhandled console errors or failed network requests during the flows above (browser console).

## Deliverable
Write `QA-Reports/PHASE-2-QA.md` into the vault at
`/root/software-factory/vault/QA-Reports/PHASE-2-QA.md` with:
- **Verdict** — PASS / FAIL / PASS-WITH-FINDINGS, and one paragraph of justification.
- **Matrix table** — `# | Criterion | Verdict | Evidence` where evidence is a command, a response
  body, a DB query result, or a screenshot path.
- **Bugs** — each as `BUG-n: title`, severity (blocker/major/minor), exact repro steps, expected vs
  actual, suspected file/line, and the evidence.
- **Not covered** — anything untestable on this host (storage driver, thumbnails, deploy).
- **Regression risk** — what a future change is likely to break.

## Hard constraints
- **Do not fix the code.** Do not commit changes to `api/**` or `web/**`. You may create throwaway
  scripts under `/tmp` or `qa/`.
- Do not `git push`.
- A claim without evidence is not a finding. If you could not reproduce something, say so plainly
  instead of guessing.

## Definition of done
- The report exists at the exact path and every matrix row has a verdict.
- Reply with: the verdict, counts of blocker/major/minor bugs, the top 3 bugs by severity with
  one-line repros, and anything you marked "not covered".
