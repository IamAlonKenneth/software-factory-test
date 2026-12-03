# TASK — CODER: two minor fixes from the P3 re-run

Both are in `QA-Reports/PHASE-3-QA.md` §"New defects". Small, surgical, test each one.

## P3-BUG-5 (minor, but every caller sees it) — publish returns a dead URL
`webBaseUrl()` strips a trailing `/assets` only. After `PUBLIC_BASE_URL` moved to `…/media`, the
publish response and the CLI print `https://host/media/templates/<slug>`, which 404s.

**Fix:** a template's public page is a **web route**, not a storage path — it must never be derived
from `PUBLIC_BASE_URL`. Add an explicit `WEB_BASE_URL` (default `http://127.0.0.1:5173` in dev,
required in production, documented in `.env.example` and `docs/DEPLOY.md`), and build the publish
`url` as `${WEB_BASE_URL}/t/${slug}`. Keep `thumbnail_url` on `PUBLIC_BASE_URL` — those are different
things and conflating them is what caused this.

**Test:** publish a template; assert the response `url` is `${WEB_BASE_URL}/t/<slug>`; a second test
asserts `thumbnail_url` still starts with `PUBLIC_BASE_URL`. Update the SDK/CLI tests and the
`docs/INTEGRATION.md` example if they assert the old shape.

## P3-BUG-6 (minor, dev only) — dev gallery blocks its own thumbnails
Dev topology is SPA `:5173` + API `:3000`, so an absolute `http://127.0.0.1:3000/media/...`
thumbnail is cross-origin against the dev CSP `img-src 'self' data:`.

**Fix in the dev/preview config only** (`web/vite.config.ts` headers): allow the dev API origin in
`img-src` when running the dev server, e.g. `img-src 'self' data: http://127.0.0.1:3000`. Do **not**
loosen `web/public/_headers` (production) or `deploy/Caddyfile` — production serves `/media` from the
same origin and must stay `'self' data:`.

**Test:** assert the dev CSP string contains the API origin and the production `_headers` file does
not. Paste the two strings.

## Constraints
Do not push. Do not change endpoint paths, the error envelope, or any other CSP directive.
`pnpm test`, `pnpm build`, `pnpm audit --prod` must stay green.

## Definition of done
Paste: the new `url` for a real publish, the two CSP strings, and the three gate tails.
