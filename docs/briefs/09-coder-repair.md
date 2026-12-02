# TASK — CODER: Phase 2 repair pass (QA FAIL + SECURITY BLOCKED)

## Role
You are CODER. Two reviewers have filed findings against your Phase 2 build. Fix them to the letter.
Read `docs/decisions/0003-repair-decisions.md` first — the product decisions are already made; do not
re-litigate them, and do not "improve" adjacent code.

## Sources of truth for this task
- `~/software-factory/vault/QA-Reports/PHASE-2-QA.md` (bugs 1–6, and the "regression risk" section)
- `~/software-factory/vault/Security-Audits/PHASE-2-SECURITY.md` (H1–H3, M1–M3)
- `docs/decisions/0003-repair-decisions.md` (D1–D4)

## Required fixes — all of them, each with a test

**H1 (security, high) — CSP is attacker-suppressible.**
`api/src/preview.ts` `injectCsp()` returns early when the input merely contains the string
`content-security-policy`. Remove the early return: always emit exactly one CSP `<meta>` inside
`<head>` (create `<head>` if absent, replace any pre-existing CSP meta rather than appending a
second). Add a regression test with a template whose `title` attribute is `Content-Security-Policy`
and assert the output still contains `http-equiv="Content-Security-Policy"`.

**H3 (security, high) — `@import` bypass.**
`cleanCss()` matches `@import\s+` and therefore misses `@import"https://…"`. Per D2, stop emitting
`<style>` at all: drop the element in the allowlist (`allowedTags` minus `style`) and apply
`cleanCss()` only to inline `style=` attributes. Keep the `url()` neutralisation for attribute
styles. Tests: `@import"…"`, `@import url(...)`, `expression()`, `url(javascript:)` — assert none
survive in `preview_html` and that the tag is gone.

**H2 / D3 (security, high) — default credentials and login brute force.**
- `loadConfig()`: remove both `?? 'admin-dev-password'` and `?? 'dev-only-session-secret-change-me-please'`.
  If either is unset, empty, shorter than 12 chars, or equal to a value shipped in `.env.example`,
  throw at startup with a message that names the variable. Apply in **every** environment.
- Add rate limiting to `POST /api/v1/auth/login`: reuse the existing limiter, keyed by client IP,
  **5 failures per 15 minutes → `429 rate_limited`**, reset on success. Tests: 5 bad passwords →
  `429` on the 6th; a correct password before the limit succeeds.
- Update `.env.example` with a comment that these values are dev-only and that startup refuses
  defaults. Make sure `scripts/dev.sh` still works (it copies `.env.example` to `.env` — that must
  now be rejected, so generate a random `SESSION_SECRET` and require the operator to set a
  password, or clearly fail with instructions).

**M1 (security, medium) — logout must invalidate.**
The admin cookie is a constant signed `'admin'`. Add a server-side session record (table
`admin_session(id, created_at, expires_at, revoked_at, ip_hash)`) with a random 128-bit id in the
cookie; every admin request checks it is live and not revoked; `POST /auth/logout` sets
`revoked_at`. Test: capture the cookie, log out, replay the cookie against `PATCH` → `401`.

**M2 (security, medium) — cookie flags.**
`secure: config.isProduction` (add `NODE_ENV` to config), `__Host-` prefix in production,
`sameSite: 'lax'` retained. Test asserts attributes on the `Set-Cookie` header for both modes.

**M3 (security, medium) — security headers.**
Register `@fastify/helmet` on the API with `contentSecurityPolicy: false` for JSON routes but
`noSniff`, `referrerPolicy: 'no-referrer'`, `frameAncestors: ["'none'"]`, and HSTS when production.
For the SPA, emit the same headers from `vite.config.ts` (dev) and add a `web/public/_headers`
file plus a documented nginx/Caddy snippet for prod. Test: `GET /api/v1/health` response carries
`x-content-type-options: nosniff` and `referrer-policy: no-referrer`.

**BUG-1 (QA, major) — oversized `html` must be `413 payload_too_large`.**
The 512 KB field cap is enforced by a JSON Schema `maxLength`, which Fastify maps to `400`. Remove
the `maxLength` from the schema and enforce field caps explicitly in the handler, throwing
`payload_too_large` (413). Cover `html`, `plain_text`, `subject`/`preheader` (200 chars), `tags`
(≤20), `variables` (≤50). Tests: 530 KB html → `413 payload_too_large`; >1 MB body → `413`; 21 tags
→ `413` (or `400` if you argue it in a comment — pick one and test it).

**BUG-2 / D1 (QA, major) — first publish invisible.**
Default gallery status filter becomes `active` + `draft` (archived hidden). Implement in both
layers: the API accepts `status` repeated or comma-free multi-value (e.g. `?status=active&status=draft`)
and defaults to those two when the param is absent; the SPA default matches and the status control
offers `All active + draft` / `Active` / `Draft` / `Archived`. Tests: API default excludes archived
and includes a fresh draft; SPA renders a just-published draft at the default URL.

**BUG-3 / D2 (QA, major, security) — remote images in preview.**
Per D2: in `sanitizePreviewHtml`, replace every `img` whose `src` is http(s) with a placeholder
`<div data-blocked-src="…" class="blocked-image">Image blocked in preview</div>` (no network
request). Data URIs may stay. Tests: http(s) img → no `src`, has `data-blocked-src`; data: URI img
survives; the string `http` does not appear in any attribute the browser would fetch.

**BUG-4 (QA, major) — health screen misattributes a DB-only outage.**
The UI shows API "Unavailable" and storage "Degraded" for a `503` that clearly reports
`database: degraded, object_storage: ok`. Render each check from its own field, and only mark the
API unavailable when the request itself fails. Test with a mocked 503 body.

**BUG-5 (QA, minor) — inert secondary button** in the empty-library state ("Check system health"):
wire it to `/health`.

**BUG-6 (QA, minor) — 404 recovery action**: offer "Search templates" (per UX §10) instead of
"Try again".

## Constraints
- **Do not `git push`.** Conventional commits, one commit per logical fix group is fine.
- Do not change the six read/write endpoint paths, the error envelope shape, or field names.
- Every fix needs a test that fails without it. The suite must grow, not shrink.
- Do not touch `docs/specs/**`. `docs/decisions/**` is read-only for you.

## Definition of done
- `pnpm test` green with the new tests; paste the count and the tail.
- `pnpm build` green.
- Paste a live proof for each of H1, H3, BUG-1, BUG-2: the curl/response or the DB row.
- Reply with: fixes applied per finding ID, new test count, anything you deliberately did not do and
  why, and the exact files touched.
