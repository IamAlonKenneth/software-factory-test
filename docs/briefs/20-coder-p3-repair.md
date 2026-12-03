# TASK — CODER: Phase 3 repair (QA FAIL — 2 major, 2 minor)

## Source
`~/software-factory/vault/QA-Reports/PHASE-3-QA.md` §"Bugs" (P3-BUG-1..4). Fix exactly these four;
do not refactor anything else. Every fix needs a test that fails without it.

## P3-BUG-1 (major) — proxied preview images never render
**Cause:** helmet sets `Cross-Origin-Resource-Policy: same-origin` on every API response. A
`sandbox=""` srcdoc iframe has an opaque origin, so the browser discards the image even though the
request returns `200 image/png`.

**Fix:** on the proxy route only, send `Cross-Origin-Resource-Policy: cross-origin` (override
helmet's value for that route — do not disable CORP globally). Keep `nosniff`, keep the cache
headers, keep no `Set-Cookie`. Also set `Cross-Origin-Embedder-Policy`-safe behaviour:
do not add COEP/CORP conflicts elsewhere.

**Test:** assert the proxy response header is `cross-origin` while `/api/v1/templates` still
returns helmet's `same-origin`. Then prove it in a browser: publish a template with a real https
image, open its preview, and confirm the image paints (not a broken icon) — paste the screenshot path
and the network entry showing our origin only.

## P3-BUG-2 (major) — stored assets have no public route
**Cause:** `PUBLIC_BASE_URL=…/assets` points at a prefix nothing serves; Caddy's `/assets/*` is the
Vite build; the storage volume is mounted only into api and worker.

**Fix (decided):** serve stored assets from the API under a **`/media`** prefix — do not reuse
`/assets`, which collides with the SPA build.
- `GET /media/*` → file from the storage driver (`fs` driver: `STORAGE_DIR`; `s3`: redirect to a
  signed/CDN URL is out of scope — return the bytes for `fs`, and for `s3` return `501` with a clear
  message naming `CDN_BASE_URL`). Content-Type from the file extension, `Cache-Control: public,
  max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`, `CORP: cross-origin` (same
  opaque-origin reason as BUG-1), and **path traversal must be impossible** — reuse the
  `assertSafeKey`/`resolveKey` checks; add a test for `..%2f`, `..%2F`, absolute paths, and null bytes.
- `publicUrl(key)` and the worker's `thumbnail_url` now produce `<PUBLIC_BASE_URL>/<key>` with
  `PUBLIC_BASE_URL` defaulting to `http://127.0.0.1:3000/media`. Update `.env.example`,
  `scripts/dev.sh`, `docs/DEPLOY.md`, and `deploy/Caddyfile` so `/media/*` proxies to `api:3000`
  while `/assets/*` stays the SPA build. Compose: no new volume needed since the API already has it.
- **Test:** store a file via the storage driver, `GET /media/<key>` → `200` with the right bytes and
  content type; traversal attempts → `400`/`404`, never a file outside the root.

## P3-BUG-3 (minor) — s3 misconfiguration prints a stack trace
Wrap startup so a configuration error prints `Error: <message>` and exits 1 with no stack. Verify by
booting `STORAGE_DRIVER=s3` with no `S3_*` and pasting the output.

## P3-BUG-4 (minor) — upstream 5xx maps to 415 instead of 502
In the proxy, check the upstream **status** before the content type: a non-2xx upstream →
`502 bad_gateway` (with the upstream status in `details`), a 2xx with a non-image type → `415`.
Test both orders with the harness.

## Constraints
- Do not `git push`. Do not change the six template endpoints, the error envelope shape, or the
  ingest transaction.
- Do not change the CORP/helmet policy for any route other than the proxy and `/media`.
- Keep `pnpm test`, `pnpm build`, `pnpm audit --prod` green.

## Definition of done
- Paste: test/build/audit tails; the proxy response headers; a browser screenshot of a rendered
  proxied image; `curl -D-` of a `/media/...` asset; the traversal refusals.
- Reply with: fixes per bug id, new test count, files touched, and the `PUBLIC_BASE_URL` change
  spelled out for the deploy docs.
