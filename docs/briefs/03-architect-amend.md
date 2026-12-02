# TASK — ARCHITECT (amendment): reconcile API contract with UX spec

## Context
Your `Architecture/00-System-Architecture.md` is accepted. UX wrote `UX-Specs/00-UX-Flow.md` in
parallel and its gallery depends on a result count, page numbers, deep links, and two filters your
endpoint table does not expose. You own the API contract, so this is your call to ratify — but the
UI's needs are real, not cosmetic.

## Required changes (surgical — edit the existing file, do not rewrite it)
1. **§6.1 endpoint table** — add `source_agent` and `sort` to the `GET /api/v1/templates` params.
   `sort` ∈ `updated_at|created_at|name`, default `updated_at desc`.
2. **§6.4 pagination** — change the list default from cursor-only to **page + limit**, with a
   `total` count, because the gallery renders "N templates", page numbers, and shareable
   `?page=3` URLs. Keep your keyset cursor design as the documented upgrade path guarded by a
   threshold (state the row count at which you would switch and why OFFSET is acceptable below it).
   Specify the response envelope exactly, e.g.
   `{ "data": [...], "page": { "number": 1, "size": 24, "total": 247, "has_more": true } }`
   Define `page` (default 1), `size` (default 24, max 100), out-of-range `page` behavior, and
   whether `total` is exact or estimated.
3. **§6.7 examples** — update the `GET /api/v1/templates` request and response examples to match
   the new envelope. Leave every other endpoint untouched.
4. **§15 Open Questions** — remove or mark resolved any item this amendment settles; do not add new
   open questions unless a genuine blocker appeared.

## Hard constraints
- Preserve every other section, heading, and decision verbatim. This is an amendment, not a rewrite.
- Do not change `POST /api/v1/templates`, the error envelope, or the idempotency spec.
- Keep the document internally consistent: no leftover cursor-only prose in §6.1/§6.4/§6.7.

## Definition of done
- File edited in place at `Architecture/00-System-Architecture.md`.
- A short `### Amendment log` subsection at the end of §6 records what changed and why (3–6 lines).
- Reply with: the exact envelope you settled on, the OFFSET/cursor threshold you set, and the
  line count of the file.
