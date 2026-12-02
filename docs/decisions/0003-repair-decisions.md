# ADR 0003 — Phase 2 repair decisions

**Status:** accepted · 2026-12-03 · Orchestrator, after QA `PHASE-2-QA.md` and SECURITY `PHASE-2-SECURITY.md`

## Context
QA returned **FAIL** (4 major, 2 minor, 0 blocker). Security returned **BLOCKED** (3 high, 3+ medium).
Two of the failures are contract ambiguities I left open in Phase 1, so I decide them here rather
than bouncing them back to the spec owners.

## Decisions

**D1 — Gallery default status filter = `active` + `draft`, archived hidden.**
BUG-2: a first publish lands as `draft` (per Architecture §15 OQ4) and the gallery defaulted to
`active`, so a brand-new template was invisible — breaking brief flow 1. UX's own open question
already recommended the union filter. Default view shows both; `Show archived` stays opt-in; the
`status` param still accepts all three. No change to publish defaults.

**D2 — Preview does not load remote images in v1.**
BUG-3 and Architecture §8.3: the viewer's browser was contacting agent-chosen hosts. A real image
proxy is the right long-term answer but it is the only SSRF sink in an otherwise SSRF-free service,
and shipping one in a repair pass is how you trade a privacy leak for an RCE. v1 renders a neutral
placeholder block for remote `img` sources and keeps the original URL in `data-blocked-src` for
debugging. Tracked condition: proxy lands in Phase 3 with an allowlist, size/timeout caps, and
private-range blocking, before any non-local deployment.

**D3 — Admin credentials fail closed.**
No `?? 'admin-dev-password'` fallback in any environment. Process refuses to start without
`ADMIN_PASSWORD` and `SESSION_SECRET`; `.env.example` keeps dev values so local onboarding still
works, and the startup error names the missing variable.

**D4 — Dependency advisories are a release gate, not a repair item.**
H4: the Fastify 4.x advisories have no patched 4.x release, and the exploitability paths
(encapsulated `notFoundHandler`, HTTP/2, multipart) are not used by this app. Upgrading Fastify 5
and React Router 7 mid-repair would invalidate the QA evidence. Gate: `pnpm audit --prod` must show
no high/critical **reachable** advisory before deploy; the Fastify 5 migration is Phase 3 work item 1.

## Consequences
- QA criteria 1 and 5 must both flip to PASS in the re-run, or the repair is incomplete.
- The preview is visibly degraded for image-heavy templates. That is the accepted cost of not
  leaking the operator's IP to arbitrary hosts during review.
- A fresh clone without `.env` fails fast with an actionable message instead of booting on
  published credentials.
