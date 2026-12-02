# ADR 0001 — Page+size pagination for the template list

**Status:** accepted · 2026-12-03 · Orchestrator, on ARCHITECT's amendment

## Context
ARCHITECT specced keyset (cursor) pagination for `GET /api/v1/templates`; UX designed a gallery with a
result count, numbered pages, and shareable `?page=3` links. Cursors cannot express a total or a page
jump. Library size is expected in the low thousands, not millions.

## Decision
`GET /api/v1/templates` uses `page` + `size` with an exact `total`:
`{ "data": [...], "page": { "number", "size", "total", "has_more" } }`.
`GET /api/v1/templates/{slug}/versions` keeps cursor pagination.

## Consequences
- Gallery can show "N templates · page X of Y" and deep-link pages.
- OFFSET cost grows with depth; above ~10,000 rows switch `/templates` to the cursor envelope, which
  ARCHITECT already specified as the upgrade path.
- `size` is the canonical param name; UX's earlier `limit` is gone.
