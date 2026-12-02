# TASK — UX (amendment): align spec with the ratified architecture

## Context
`Architecture/00-System-Architecture.md` now exists. Read §6 (API Contract), §8 (Preview safety),
and §5 (Data Model) before editing. Your spec assumed an API that did not exist yet; the parts that
were right stay as they are, the parts that differ must be corrected.

## Required changes (surgical — edit the existing file, do not rewrite it)
1. **Pagination** — the ratified contract is settled by ARCHITECT in §6.4. Update every place you
   assumed `{ data, page, limit, total }`: URL scheme rules, `Gallery` component table, state
   coverage matrix, and any wireframe label showing a page count. Use the ratified envelope and
   param names exactly (`page`, `size`, `page.number`, `page.total`, `page.has_more` if that is what
   §6.4 says — read it, do not assume).
2. **Filters** — your `AgentFilter` and `SortControl` must map to params the API actually exposes.
   Correct param names to the ratified contract (`source_agent`, `sort`), and if a control you
   designed has no backing param, either drop it or note it in Open Questions.
3. **Detail / versions endpoints** — confirm your URL scheme and tabs match §6.1 exactly, including
   `/versions/{version}` for the pinned snapshot. Fix any drift.
4. **Error states** — map your error surfaces to the real `{ error: { code, message, request_id } }`
   envelope and the real error code list in §6.3. Name the code that triggers each error state
   (e.g. `not_found` → your 404 screen, `rate_limited` → your toast).
5. **Open Questions** — delete items that are now answered by the architecture (start with #1, #2,
   #3, #9 if resolved there). Renumber and keep the rest. Do not invent new ones unless a genuine
   conflict remains.

## Hard constraints
- Preserve all sections, flows, wireframes, and tokens that do not conflict. Do not redraw
  wireframes that are already correct.
- Do not weaken coverage: every screen keeps its full state list.
- If the architecture contradicts a UX principle in a way you think is wrong, keep the architecture
  and log the objection in Open Questions with your recommended alternative.

## Definition of done
- File edited in place at `UX-Specs/00-UX-Flow.md`.
- A short `### Amendment log` at the end of §2 and §5 records what changed (3–6 lines total is fine).
- Reply with: the pagination envelope you now reference, which Open Questions you deleted and why,
  and the line count of the file.
