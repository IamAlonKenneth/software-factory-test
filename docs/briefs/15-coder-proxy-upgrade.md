# TASK — CODER: Phase 3 hardening A — dependency upgrade + image proxy

## Role
CODER. Two changes, in this order. Do the upgrade first and get the suite green before touching the
proxy — if both are in flight at once you will not know which one broke the app.

## Read first
- `docs/decisions/0004-phase3.md` (D1 proxy rules, D2 upgrade-first)
- `docs/specs/00-System-Architecture.md` §8.3 (as amended by ARCHITECT — read it, it now specifies
  the endpoint and guards) and §6.1 (the proxy endpoint row)
- `api/src/app.ts`, `api/src/preview.ts`, `web/package.json`

## Part 1 — upgrade to a patched tree (D2)
- **Fastify 4 → 5** (and its plugins: `@fastify/cookie`, `@fastify/helmet`, `@fastify/rate-limit`,
  `@fastify/static` if present). Fastify 5 changes to handle: removed `reply.getResponseTime`,
  changed `request.body` typing, `logger` options, route `schema` behaviour for `additionalProperties`,
  and plugin version majors. Fix them properly; do not pin back.
- **React Router 6 → 7** in `web/` (data router APIs are compatible; the future flags you were
  warned about become defaults). Keep the same routes and URL behaviour.
- Re-run the whole suite and `pnpm build` after each upgrade, separately, and paste both results.
- `pnpm audit --prod` before and after: paste both summary lines.

## Part 2 — image proxy (D1)
New endpoint `GET /api/v1/preview/image?u=<url>`:
- Response is the image bytes with the fetched `Content-Type` (must match `image/*`), plus
  `Cache-Control: public, max-age=86400, immutable`, `X-Content-Type-Options: nosniff`, and **no**
  cookies. Cache hit → serve from storage, no outbound request.
- Guards, in this order, each with its own test:
  1. `u` missing / not a valid absolute URL → `400 invalid_request`
  2. scheme not `https` (unless `ALLOW_INSECURE_PROXY=true` in dev/test) → `400`
  3. host resolves to a blocked address → `403` (`forbidden`): loopback, `10/8`, `172.16/12`,
     `192.168/16`, `169.254/16` (incl. `169.254.169.254`), `0.0.0.0/8`, `::1`, `fc00::/7`, `fe80::/10`
  4. redirect → not followed (or one hop, re-validated); more than one → `502`
  5. timeout 3 s connect / 5 s total → `504`
  6. body > 5 MB → `413 payload_too_large`
  7. non-`image/*` content type → `415`
- Cache by `sha256(bytes)` in the storage driver; the storage key must never be derived from the URL.
- **Testability requirement:** the network hop must be injectable. Export the guard as a pure
  function (`isBlockedAddress(ip)`, `validateProxyUrl(u)`) and take a `fetchImpl` in the route
  factory so tests use a stub. Unit-test `isBlockedAddress` against at least 12 addresses including
  IPv6 and the metadata endpoint; test every guard above with the stub; one happy path asserting
  bytes are cached and the second request performs **zero** fetches.

## Integration with the preview
- `sanitizePreviewHtml` currently replaces remote `<img>` with a placeholder (ADR 0003 D2). Change it
  to rewrite `src` to `/api/v1/preview/image?u=<encoded original>` instead, keeping `data-blocked-src`
  only when the URL is not http(s). The CSP must allow `img-src 'self' data:` — not `https:`.
- Run the existing preview tests; update the ones that asserted a placeholder for http(s) sources.
  Keep the test that a `data:` URI renders untouched, and keep the test that a blocked scheme
  (`javascript:`) is inert.

## Constraints
- Do not `git push`. No new runtime dependency you cannot justify in one line.
- Do not change the six existing endpoint paths, the error envelope, or the ingest transaction.
- Every guard needs a test that fails without it.

## Definition of done
- `pnpm test`, `pnpm build`, `pnpm audit --prod` — paste all three.
- Paste: before/after audit summary, the proxy happy-path response headers (`curl -D-`), and a
  refused-private-address response.
- Reply with: files touched, new test count, upgrade breakages you had to fix, and anything deferred.
