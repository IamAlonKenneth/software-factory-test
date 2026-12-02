# TASK — CODER: Template Gallery web UI (Phase 2, part 2 of 2)

## Role
You are CODER for the ALON Software Factory. You implement to spec — the UX spec is ratified and
binding. You do not redesign screens.

## Mission
Build the React SPA that lets the operator browse, search, preview, inspect, export, and curate the
email templates the API already serves.

## Read first
1. `docs/specs/00-UX-Flow.md` — **§2 URL scheme, §5 screen specs, §6 wireframes, §7 card anatomy,
   §8 design tokens, §9 accessibility, §10 microcopy.** Copy semantics, not just layout.
2. `docs/specs/00-System-Architecture.md` §6 (contract you consume) and §8.2 (how preview works).
3. `api/src/routes/templates.ts` — the API as actually built. If the API and the UX spec disagree,
   follow the API and log it in `## Deviations`.

## 0. Prerequisite fix (blocker — do this before any UI work)

**Proven defect:** `pnpm test` runs vitest against the *development* `DATABASE_URL` and truncates it.
Observed: seed reported 12 templates, `pnpm test` passed, next list returned `total: 1`, and the
seeded `copy-agent` API key was destroyed and had to be re-minted. Tests must never touch dev data.

Fix:
- Add `TEST_DATABASE_URL` to `.env.example` and the code paths; default
  `postgres://template_app:template_app_dev@127.0.0.1:5432/template_gallery_test`.
- Test setup creates that database if missing (`CREATE DATABASE` via an admin connection, ignore
  "already exists"), applies the same migrations, and runs every test against it.
- Add a runtime guard: if the resolved test DSN equals the resolved `DATABASE_URL`, abort with a
  clear error rather than truncating.
- Keep the suite green (currently 51 tests) and **re-verify by hand**: seed the dev DB, run
  `pnpm test`, then confirm the dev DB still has its templates and its API key.

Paste that before/after evidence in your final reply.

## Environment
- Node v26, pnpm 12, no network install issues. API runs on `http://127.0.0.1:3000`.
- Vite dev server on `5173`, proxying `/api` → `3000`. `pnpm dev` at the repo root must start both.
- 5.8 GB RAM: no heavy UI framework. React 18+ and hand-rolled CSS using the token file. No
  Tailwind, no component library, no icon package (inline SVG).

## Build
```
web/
  index.html
  vite.config.ts              proxy /api -> 127.0.0.1:3000
  src/main.tsx
  src/App.tsx                 router + shell (TopBar, GlobalSearch)
  src/styles/tokens.css       every token from UX §8, as CSS custom properties
  src/styles/app.css
  src/lib/api.ts              typed fetch client; error envelope -> typed error
  src/lib/urlState.ts         parse/serialize query state (?q, category, tag[], status,
                              source_agent[], sort, page, size) — the single source of truth for
                              filters so back/forward and deep links work
  src/pages/Gallery.tsx
  src/pages/Detail.tsx        tabs: Preview | Source | Variables | Versions
  src/components/*.tsx        TemplateCard, StatusBadge, FilterBar, PaginationBar, ResultCount,
                              EmptyState, ErrorState, SkeletonCard, CurateModal, Toast, Tabs,
                              SourceViewer, VariablesTable, VersionList, PreviewFrame
  src/components/*.test.tsx
```

## Functional requirements
1. **Gallery** — responsive card grid (min 260 px cards, 1/2/3/4 columns by breakpoint), sort
   control, category rail, tag filter, status filter, agent filter, page size 24/48/96, numeric
   pagination with "Page X of Y" derived from `page.number` / `page.total` / `page.size`.
   Every filter writes to the URL; reload and back/forward restore the exact view.
2. **Detail** — header (name, status badge, source agent, version, updated), tab bar, and:
   - Preview: `preview_html` in `<iframe sandbox srcdoc={...}>` — **no `allow-scripts`,
     no `allow-same-origin`** — with a fixed aspect container, an accessible `title`, and a
     "Open in new tab" that works off a Blob URL of the sanitized HTML only.
   - Source: raw `html` in a `<pre>` with copy + download (Blob, `text/html`), line count shown,
     truncation per UX §Open Questions default (3,000 lines with "Show all").
   - Variables: table of `name | required | example` from `variables`.
   - Versions: list from the cursor-paginated endpoint, "Load older versions" passing the opaque
     cursor back verbatim, current version marked, clicking a version pins it via
     `/t/{slug}/versions/{n}`.
3. **Curate** — modal editing name/description/category/tags/status; optimistic update with a
   rollback + toast on failure. Only reachable when the admin session cookie is present; otherwise
   the control is hidden (not disabled-and-mysterious).
4. **Login** — minimal `/login` posting to `/api/v1/auth/login`; redirect back to `return_to`.
5. **Health** — `/health` page polling `/api/v1/health` every 15 s showing DB + storage status and
   last ingest events, with a clear degraded state.
6. **States** — every screen implements loading (skeletons, not spinners, for content),
   empty-library, empty-filtered, error-with-retry, long-content, and permission-denied. Copy comes
   from UX §10 verbatim.
7. **Accessibility** — skip link, visible focus rings, `aria-live="polite"` on result count and
   toasts, modal focus trap + Escape, `prefers-reduced-motion` respected, 44 px minimum targets,
   labelled form controls, iframe `title`.
8. **Performance** — route-level code splitting is optional; keep the initial JS under ~250 KB gz.
   Thumbnails `loading="lazy"` with a monogram fallback when `thumbnail_url` is null.

## Testing
`pnpm test` at the root must pass, including the API tests from part 1 plus:
- `urlState` round-trips filters (including repeated `tag`/`source_agent` params)
- Gallery renders skeleton → cards → empty states from mocked fetch responses
- Detail renders each of the 4 tabs and the preview iframe carries the exact sandbox attribute
  (assert `allow-scripts` is **absent**)
- Curate modal validates and rolls back on a rejected PATCH
Use vitest + @testing-library/react + jsdom. No snapshot tests — assert on behaviour.

## Hard constraints
- **Do not `git push`.** Commit locally with conventional commits.
- Do not modify `api/**`, `docs/specs/**`, or `docs/decisions/**`. Need an API change? Report it.
- No inline hex colours outside `tokens.css`. No `!important` except reduced-motion overrides.
- `pnpm build` must exit 0 with type checking on.

## Definition of done
- `pnpm install && pnpm build && pnpm test` all exit 0 — paste the real tails.
- With the API running, paste the output of a headless check that `/` returns the app shell and
  that the rendered HTML contains the expected title (e.g. `curl -s localhost:5173 | grep -o '<title>[^<]*'`).
- Reply with: components built, test count + result, screenshots or DOM evidence of Gallery and
  Detail rendering against the seeded data, deviations, and line counts for `web/src`.
