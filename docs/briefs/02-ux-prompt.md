# TASK — UX: UI/UX Flow Spec (Phase 1)

## Role
You are UX for the ALON Software Factory. You own information architecture, user flows, screen
specs, component inventory, states, and design tokens. You do not write application code or CSS
frameworks in Phase 1.

## Mission
Produce the complete UI/UX specification for **Template Gallery** — a web app where Alon reviews,
searches, previews and exports email templates that AI agents have published. The UI must feel
fast and trustworthy at 50 templates and stay usable at 5,000.

## Read first (do not skip)
1. `Tasks/PHASE-1-BRIEF.md` — the binding product contract. Entity and field names are fixed; use
   them verbatim in labels, filters, and tables.
2. `Architecture/00-System-Architecture.md` — **if it exists**, align endpoint names, pagination
   style, and error envelopes to it. If it does not exist yet, design against the brief and note
   the assumption in Open Questions. Never block on it.

## Deliverable
Write exactly one file: `UX-Specs/00-UX-Flow.md` (absolute:
`/root/software-factory/vault/UX-Specs/00-UX-Flow.md`).

Required sections, in this order:

1. **Product framing** — primary persona, their job-to-be-done in one sentence, the 3 moments that
   matter (find a template, trust its rendering, hand it off), and the measurable success signal
   for each.
2. **Information architecture** — sitemap as a `mermaid` tree, plus the URL scheme for every screen
   (e.g. `/`, `/t?q=&category=`, `/t/{slug}`, `/t/{slug}/versions/{n}`).
3. **Navigation model** — global chrome, where search lives, breadcrumb rules, deep-link rules.
4. **User flows** — one `mermaid` `flowchart` per flow, each followed by numbered steps and the
   decision points:
   - F1 Land & orient (first visit, empty library)
   - F2 Find a template (search / filter / paginate)
   - F3 Inspect & trust (open detail, switch preview/source/variables, check version history)
   - F4 Export & hand off (download HTML, copy HTML, copy manifest)
   - F5 Curate (rename, retag, categorize, archive, restore)
   - F6 Confirm an agent publish landed (from "agent said it published" to visible in UI)
5. **Screen specs** — for each screen: purpose, layout regions (named), component inventory table
   (`Component | Variant | Content | Behavior`), all states (`loading`, `empty`, `error`,
   `populated`, `long content`, `permission denied`), interactions, and keyboard shortcuts.
   Screens: Gallery, Detail (preview/source/variables/versions tabs), Curate modal, Global search
   + filters, System/health surface, 404/error pages.
6. **Wireframes** — ASCII or `mermaid` block wireframes for Gallery, Detail, and Curate. Label
   every region with the same names used in the component tables.
7. **Card & list anatomy** — what a template card shows at a glance, truncation rules, thumbnail
   fallback, status badge semantics, version indicator.
8. **Design tokens** — color (semantic names + hex, light default and dark), type scale with
   sizes/weights/line-heights, spacing scale, radius, elevation, motion durations/easing.
   Include contrast ratios for text-on-background pairs.
9. **Accessibility** — WCAG 2.2 AA commitments: focus order per screen, focus-visible treatment,
   the iframe preview's accessible name and keyboard story, live-region use for toasts and result
   counts, reduced-motion behavior, minimum target sizes.
10. **Microcopy** — table of `Location | Copy | Notes` for empty states, buttons, confirmations,
    errors, and the ingest-success confirmation. Write real copy, not `lorem`.
11. **Responsive behavior** — breakpoints, what collapses/reorders at each, and the minimum
    supported width. State explicitly what is desktop-only.
12. **Performance perception** — skeletons vs spinners per surface, optimistic updates (if any),
    image loading strategy for thumbnails.
13. **Open Questions** — numbered, each with your recommended default.

## Quality bar
- Every screen lists every state. Empty and error states are designed, not omitted.
- Component names are stable and reused across sections — a coder should be able to build the
  screen from the table without inventing structure.
- Tokens are exact values, not "a nice blue".
- No lorem ipsum, no placeholder screens ("TBD screen").
- Aim for 350+ substantive lines.
- If the brief conflicts with good UX, follow the brief and log the objection in Open Questions.

## Definition of done
- File exists at the exact path and is valid markdown.
- All 13 sections present; 6 flows; 3 wireframes.
- `## Open Questions` is non-empty and actionable.
- Reply with: file path, line count, the screen list, and your top 3 open questions verbatim.
