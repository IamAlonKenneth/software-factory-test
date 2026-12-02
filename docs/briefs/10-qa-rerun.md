# TASK — QA (re-run): verify the Phase 2 repair pass

## Context
You filed `QA-Reports/PHASE-2-QA.md` with verdict **FAIL** (4 major, 2 minor). CODER has since
applied a repair pass responding to your bugs 1–6 and to the security findings. Your job is to
decide whether the verdict flips — with the same standard of evidence you used the first time.

## What to do
1. Read `docs/decisions/0003-repair-decisions.md` — three of your findings were resolved by a
   product decision (D1 default filter, D2 images blocked, D3 fail-closed credentials). Judge the
   *decided* behaviour, not your original expectation, and say so where they differ.
2. **Re-run your full 19-criterion matrix.** Do not only re-test the fixed items: a repair pass is
   exactly where regressions appear. Re-use your evidence scripts in `qa/` and your browser flows.
3. Verify each fix specifically:
   - BUG-1: 530 KB `html` → `413 payload_too_large`; >1 MB body still `413`.
   - BUG-2: publish a brand-new template, open the gallery at its **default** URL with no params —
     the template is visible. Then check `status=archived` still hides archived ones.
   - BUG-3: publish a template with `<img src="http://127.0.0.1:8899/beacon.png">`, load the
     preview, and confirm **no request reaches your listener**. Then confirm data-URI images still
     render.
   - BUG-4: stop the database only, load `/health` — Database degraded, Object storage ok, API
     answered (not "unavailable"). Restart it and confirm recovery.
   - BUG-5 / BUG-6: the empty-state secondary button navigates; the 404 offers "Search templates".
   - Security H1/H3: a template containing the literal string `Content-Security-Policy` in an
     attribute still gets a CSP meta; a `<style>@import"…"</style>` produces no `<style>` element
     and no fetch.
   - Security H2: with `ADMIN_PASSWORD` unset the process refuses to start (prove it, then restore);
     6 bad logins return `429`.
   - Security M1: logout then replay the old cookie → `401`.
4. Re-check the quality gates: `pnpm test`, `pnpm build`, no console errors, and that
   `pnpm test` still does not damage the dev database.

## Deliverable
**Update** `QA-Reports/PHASE-2-QA.md` in place: keep the original matrix, add a
`## Re-run (post-repair)` section with a `Criterion | Before | After | Evidence` table, a new
verdict, and any new bugs (number them from BUG-7 onward). Do not delete the original findings —
the history is the point.

## Rules
- Same evidence standard: no claim without a command, response, DB row, or screenshot.
- Do not fix code. Do not push.
- If the verdict is still FAIL, say exactly which criteria and why, and stop there.

## Definition of done
- The report carries a `## Re-run (post-repair)` section and a clear final verdict.
- Reply with: final verdict, which criteria flipped, any new bugs, and the test/build tails.
