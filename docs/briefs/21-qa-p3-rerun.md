# TASK — QA (re-run): Phase 3 after the proxy/asset repair

## Context
You filed `QA-Reports/PHASE-3-QA.md` with **FAIL** (P3-BUG-1..4). CODER has applied a repair. Decide
whether Phase 3 passes — same evidence standard as before.

## Re-verify these specifically
1. **P3-BUG-1** — publish a template with a real `https` image, open the preview in a browser: the
   image paints, and the network panel shows only our origin. Paste the screenshot and the request
   list. Also confirm the proxy response now carries `Cross-Origin-Resource-Policy: cross-origin`
   while `/api/v1/templates` still carries `same-origin`.
2. **P3-BUG-2** — `GET /media/<key>` returns the stored bytes with the right `Content-Type` and
   immutable caching; the URL the worker writes into `thumbnail_url` actually resolves; and with
   `THUMBNAILS=on` (or the fake-renderer harness) the gallery card shows the thumbnail instead of the
   monogram. Traversal attempts (`..%2f`, `..%2F`, absolute path, null byte) are refused.
3. **P3-BUG-3** — `STORAGE_DRIVER=s3` with no `S3_*` prints one clear error line, no stack trace.
4. **P3-BUG-4** — upstream `500` now maps to `502 bad_gateway`, while a 2xx with `text/html` still
   maps to `415`.

## Then re-run the regression you own
5. The A.1 matrix (19 Phase-2 criteria) once more — the repair touched storage, headers and Caddy.
6. The SDK path (criteria 9–14) once — `PUBLIC_BASE_URL` and the media prefix changed, so verify the
   publish → gallery → detail chain still holds and the CLI transcript is unchanged.
7. Deploy artifacts: `deploy/compose.yaml` + `Caddyfile` still parse; `/media` routes to the API and
   `/assets` still serves the SPA build; `docs/DEPLOY.md` matches the new `PUBLIC_BASE_URL`.
8. Quality gates: `pnpm test`, `pnpm build`, `pnpm audit --prod`, clean browser console.

## Deliverable
**Update** `QA-Reports/PHASE-3-QA.md` in place with a `## Re-run (post-repair)` section: verdict,
a `Bug | Before | After | Evidence` table, any new bug numbering from `P3-BUG-5`, and the final
quality-gate block. Keep the original report intact.

## Rules
Do not fix code. Do not push. Evidence or it did not happen.
