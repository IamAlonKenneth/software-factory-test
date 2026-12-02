# Template Gallery — UX Flow Specification

| Field | Value |
|---|---|
| Deliverable | `UX-Specs/00-UX-Flow.md` |
| Project | first-test-project / ALON Software Factory |
| Owner | UX (profile `ux`) |
| Version | 1.1 — Phase 1, amended to the ratified `Architecture/00-System-Architecture.md` §6 contract |
| Source of truth | `Tasks/PHASE-1-BRIEF.md` (entity and field names reproduced verbatim) |
| Architecture dependency | `Architecture/00-System-Architecture.md` §5 (data model), §6 (API contract), §6.4 (pagination), §8 (preview safety). This spec is amended to the ratified contract; see the Amendment logs at the end of §2 and §5. |
| Scope | Read-first gallery: browse, search, preview, inspect versions and variables, export, curate metadata. No HTML editing, no sending, no WYSIWYG. |

**Reading conventions.** `MUST` = build-blocking requirement. Component names in `CamelCase` are stable identifiers reused in every table and wireframe. Field names in `snake_case` are the canonical contract from the brief and appear verbatim in filters, tables, and copy where the user is looking at raw data. Sizes are CSS pixels at 1× unless stated.

---

## Contents

1. Product framing
2. Information architecture
3. Navigation model
4. User flows (F1–F6)
5. Screen specs (Gallery, Detail, Curate, Search + Filters, System/health, Errors)
6. Wireframes
7. Card & list anatomy
8. Design tokens
9. Accessibility
10. Microcopy
11. Responsive behavior
12. Performance perception
13. Open Questions

---

## 1. Product framing

### 1.1 Primary persona

**Alon — operator/creator, sole admin.** Technical, impatient, works on a 27″ desktop during the day and reads on a laptop at night. He already knows what an email template is and does not need onboarding to the concept; he needs to stop trusting his memory of what an agent said it shipped. He is the only human with write access in v1. Secondary actors: **template-producing agents** (machine callers, never see the UI) and a **future read-only collaborator** (browse and export only; UI must already behave when that role exists).

### 1.2 Job to be done

> When an agent tells me it published an email template, I want to see exactly what it produced, confirm it renders the way a recipient would see it, and get the artifact into my next step — without opening a repo, a JSON blob, or a database console.

### 1.3 The three moments that matter

| # | Moment | User's question | Design obligation | Measurable success signal |
|---|---|---|---|---|
| M1 | **Find a template** | "Which one is the welcome email, and is it the current one?" | Search is one keystroke away and covers what the user remembers (name, subject, description); filters survive reload and sharing; the current version is visible before opening. | p90 time from landing to opening the intended template ≤ 10 s; zero-result searches < 5% of search sessions; ≤ 2 interactions from `/` to a filtered result set. |
| M2 | **Trust its rendering** | "Does this actually render, and is it what the agent claims?" | The preview is the hero of the detail screen, sandboxed and honest about failure; source, variables, and version history are one tab away and never hidden behind a modal; provenance (`source_agent`, `content_hash`, timestamps) is copyable. | ≥ 70% of detail sessions reach a rendered `PreviewFrame` (not just header/metadata); preview hard-failures < 0.5% of opens and always show a cause + escape hatch; ≥ 25% of detail sessions inspect a second tab. |
| M3 | **Hand it off** | "How do I get this HTML into the thing that will send it?" | Export is reachable from card and detail; download produces a predictable filename; copy confirms exactly what was copied (version + size); manifest is a real documented shape. | Copy/download success ≥ 95% of attempts; median ≤ 3 interactions from detail to clipboard; < 2% of export attempts followed by a support question about which version was copied. |

### 1.4 Design principles

1. **The preview is the product.** Metadata is supporting evidence. Every layout decision protects the rendered frame's size and legibility.
2. **Truth before decoration.** Never render a fake thumbnail, never claim "published" without an `IngestEvent` to point at, never hide a failed render behind a generic card.
3. **The URL is the state.** Every filter, tab, page, and pinned version is shareable. If it cannot be recreated from a URL, it is transient by definition.
4. **Read-first, one write path.** Curate is the only mutation surface in the human UI; HTML is owned by the publishing agent, and the UI says so out loud.
5. **Density with air.** 24 cards must scan in one screenful without a wall of chrome. At 5,000 templates the answer is better search and pagination — not smaller type.

### 1.5 Explicit non-goals (inherited from brief §7)

Sending email, campaign scheduling, a WYSIWYG/HTML editor, multi-tenant billing, a native mobile app. The UI does not offer "publish", "rollback", or "delete" — it offers **export**, **curate metadata**, **archive**, **restore**.

---

## 2. Information architecture

### 2.1 Sitemap

```mermaid
flowchart TD
    Root["Template Gallery"] --> Gallery["Gallery /"]
    Root --> Detail["Template detail /t/{slug}"]
    Root --> Search["Search results /t?q="]
    Root --> System["System health /system"]
    Root --> Errors["Error surfaces /404 /403 /500"]

    Gallery --> G1["Filtered gallery /t?category=&tag=&status=&source_agent="]
    Gallery --> G2["Paginated gallery /t?...&page=&size="]
    Gallery --> G3["Curate modal /t/{slug}/edit"]

    Detail --> D1["Preview tab /t/{slug}/preview"]
    Detail --> D2["Source tab /t/{slug}/source"]
    Detail --> D3["Variables tab /t/{slug}/variables"]
    Detail --> D4["Versions tab /t/{slug}/versions"]
    D4 --> D5["Pinned snapshot /t/{slug}/versions/{version}"]
    Detail --> D6["Export menu + manifest preview"]
    Detail --> D7["Curate modal /t/{slug}/edit"]

    Search --> S1["Result set = filtered gallery"]
    Search --> S2["Command palette overlay - no URL of its own"]

    System --> Y1["Health summary"]
    System --> Y2["Service status"]
    System --> Y3["Ingest events /system#ingest-events"]
```

### 2.2 URL scheme

| Screen | URL pattern | Notes / canonicalization |
|---|---|---|
| Gallery | `/` | Defaults: `sort=updated_at` (desc), `status=active` + `status=draft` (archived hidden; see Open Questions 1), `size=24`, `page=1`. Defaults are **not** written to the URL. |
| Filtered gallery | `/t?q=&category=&tag=&tag=&status=&source_agent=&sort=&page=&size=` | `q` URL-encoded; `tag` (AND) and `source_agent` (OR) repeatable; `category` single value; `status` one of `active`, `draft`, `archived` (`all` = omit the param); `sort` one of `updated_at`, `created_at`, `name`; `size` 1–100. Unknown params are dropped and the URL is replaced (not pushed). |
| Search results | `/t?q=<term>` | Same screen as Gallery; `q` sets the inline `SearchInput` and the results heading. |
| Detail | `/t/{slug}` | 302 → `/t/{slug}/preview` (keeps a single canonical tab URL). |
| Detail — preview | `/t/{slug}/preview` | Current version. |
| Detail — source | `/t/{slug}/source` | Current version HTML, read-only, line numbers. |
| Detail — variables | `/t/{slug}/variables` | Declared merge vars for the current version. |
| Detail — versions | `/t/{slug}/versions` | Newest-first timeline. |
| Pinned snapshot | `/t/{slug}/versions/{version}` | Immutable view of version `version`; banner marks it historical; export is allowed from this version. A nonexistent version → 404 `not_found` with "Version not found" copy, not a silent clamp. |
| Curate (modal) | `/t/{slug}/edit` | Intercepting route over Detail. Direct load (hard refresh, shared link) renders the same form as a full-page `CurateScreen` at `/t/{slug}/edit` with the same regions. |
| System health | `/system` | `#ingest-events` anchors the event ledger; auto-refresh pauses while the tab is hidden. |
| Not found | `/404` and any unmatched path | Renders `NotFoundPage` inside the normal chrome; the URL is preserved for diagnosis. |
| Forbidden | `/403` | Authenticated session that lacks the admin role (`forbidden`, 403). Reads are public, so an anonymous visitor never lands here; a write without a session is `unauthenticated` (401) → sign-in. |
| Server error | `/500` | `internal` (500) rendered by the error boundary with the envelope's `request_id`. |

UI routes are `/t/...`; each maps 1:1 onto an Architecture §6.1 API endpoint — list `GET /api/v1/templates`, detail `GET /api/v1/templates/{slug}`, history `GET /api/v1/templates/{slug}/versions`, snapshot `GET /api/v1/templates/{slug}/versions/{version}`, curate `PATCH /api/v1/templates/{slug}`. No other API path is used.

### 2.3 URL state rules

- **Shareability:** filters, sort, page, `size`, tab, and pinned version MUST be encoded in the URL. Open dropdowns, palette draft text, scroll offset, and hover state MUST NOT be.
- **Back/forward:** browser Back from Detail returns to the exact filtered page (including `page` and `q`). Opening a modal pushes a history entry; dismissing it (Esc, backdrop, Cancel) calls history back, so Forward reopens it.
- **Canonicalization:** multiple `tag` and `source_agent` values are sorted alphabetically; `page=1`, the default `sort`, and empty params are removed via `replaceState`; a trailing slash redirects to the canonical form.
- **Invalid input:** `page` and `size` are clamped server-side, not rejected (Architecture §6.4): `page` below 1 becomes 1, past the last page becomes the last page, and `size` is clamped to 1–100. The response echoes the applied values in `page.number`/`page.size`; when `page.number` differs from the request, the UI replaces the URL and shows a one-time notice ("Showing the last page — page 999 doesn't exist"). Malformed `status`/`sort` falls back to the default and drops the param. Unknown slugs return 404 `not_found` and never redirect to a guess.
- **Rename safety:** `slug` is treated as an immutable identifier. Renaming changes `name` only; the URL and all existing links keep working. This is stated in the Curate form.

### 2.4 Canonical field → label mapping

The brief fixes these names; the UI uses them verbatim wherever data identity matters (filters, tables, detail meta, manifest) and humanizes only the surrounding sentence.

| Contract field | UI label | Where it appears |
|---|---|---|
| `EmailTemplate.name` | Name | Card title, Detail header, Curate `NameField` |
| `EmailTemplate.slug` | Slug | `MetaPanel`, Curate read-only row, copy action |
| `EmailTemplate.description` | Description | Card body, Detail subhead, Curate `DescriptionField` |
| `EmailTemplate.category` | Category | `CategoryChip`, `CategoryRail`, `CategorySelect`, URL `category` |
| `EmailTemplate.tags` | Tags | `TagRow`, `TagInput`, `TagFilter`, URL `tag` |
| `EmailTemplate.status` | Status | `StatusBadge`, `StatusFilter`, `StatusSelect` (draft / active / archived) |
| `EmailTemplate.source_agent` | Source agent | Card meta, `MetaPanel`, `AgentFilter`, `IngestEventTable` |
| `EmailTemplate.current_version_id` | Current version | Implied by the `VersionPill`; never shown as a raw UUID |
| `TemplateVersion.version` | Version | `VersionPill` ("v4"), timeline, snapshot header |
| `TemplateVersion.subject` | Subject | Detail subhead, preview toolbar context, manifest |
| `TemplateVersion.preheader` | Preheader | Detail meta, manifest preview, variable-inspection context |
| `TemplateVersion.plain_text` | Plain text | Source tab secondary panel, manifest |
| `TemplateVersion.variables` | Variables | `VariablesTable`, manifest |
| `TemplateVersion.thumbnail_url` | — | Consumed by `CardThumb`; URL never surfaced in UI |
| `TemplateVersion.content_hash` | Content hash | `MetaPanel` (short form + copy), `IngestEventTable` accordion |
| `IngestEvent.idempotency_key` | Idempotency key | `IngestEventTable` accordion, truncated middle |
| `IngestEvent.received_at` | Received | `IngestEventTable` |

### Amendment log

- Pagination is `page` + `size` (1-based; `size` default 24, max 100) over the `{ data, page: { number, size, total, has_more } }` envelope — not `limit` or a flat `total` (Architecture §6.4).
- Filters use `source_agent` (repeatable, OR) and `sort` (`updated_at` default | `created_at` | `name`); UI routes map 1:1 to `/api/v1/templates/...` and the snapshot path is `/versions/{version}` (§6.1).
- Reads are public; 403 is only "authenticated but not admin", and a write without a session is 401 `unauthenticated` (§6.1, §10.6).

---

## 3. Navigation model

### 3.1 Global chrome

- **`AppShell`** owns four regions: `TopBar` (56 px, sticky, full width), `CategoryRail` (240 px, below TopBar, own scroll), `ContentRegion` (fluid, max-width 1440 px with 32 px gutters), `ToastHost` (bottom-right, above content).
- **`TopBar`** left→right: `BrandLockup` ("ALON · Template Gallery", links to `/`), `GlobalSearchTrigger` (min 320 px, max 560 px, shows the `/` and `⌘K` hints), spacer, `SystemStatusDot` (green/amber/red, links to `/system`, tooltip "Ingest healthy · last event 12s ago"), `AccountMenu` (avatar initials, role label, "System health", "Keyboard shortcuts", "Sign out").
- **`CategoryRail`** is the only persistent filter navigation: "All templates" (count), then categories with counts, then a divider and "Archived" (count, only when > 0), then "System health" pinned to the bottom. It collapses to a `RailToggle` icon button at < 1280 px and becomes the `FilterDrawer` trigger at < 1024 px.
- **Active state:** exactly one `CategoryNavItem` is current; it uses the accent-subtle fill plus a 2 px left accent bar. Filter chips in `FilterBar` that duplicate a rail selection stay in sync; the rail is a shortcut, not a second source of truth.
- **No breadcrumb on Gallery.** The Gallery is home; a breadcrumb there would be noise.

### 3.2 Where search lives

- **Tier 1 — `GlobalSearchTrigger`** in `TopBar`, always visible. Opens the **`SearchPalette`** overlay (`⌘K` / `Ctrl+K` or `/`). The palette searches templates (name, subject, description per brief §5.2) and offers navigation commands (categories, System health, shortcuts). Selecting a template goes straight to `/t/{slug}/preview`; pressing Enter on the query goes to `/t?q=<term>`.
- **Tier 2 — `SearchInput`** in `GalleryToolbar`, visible on `/` and `/t`. Synchronized with `q`; typing updates results after a 250 ms debounce and the URL after 400 ms of idle (replaceState, so Back does not step through every keystroke). Clearing restores the unfiltered view and keeps focus.
- **Tier 3 — in-page find** (`⌘F`) is never intercepted. Web-native find must work on the source tab and on rendered text.
- **No search on Detail.** Search belongs to chrome; a second search field on Detail would compete with tab navigation. `GlobalSearchTrigger` remains available.

### 3.3 Breadcrumb rules

Breadcrumbs appear **only on Detail** (`BreadcrumbBar`, directly above `DetailHeader`):

- Levels, max 3: `Gallery` → `{Category}` → `{Name}`.
- `Gallery` links to `/`; `{Category}` links to `/t?category={slug}`; `{Name}` is plain text (current page, `aria-current="page"`).
- If `category` is empty, the breadcrumb is `Gallery` → `Uncategorized` → `{Name}`. "Uncategorized" is plain text in v1: the ratified API has no empty-category predicate (`category` is an exact match), so `/t?category=__none` would return nothing; the link is re-enabled when Open Questions 2 lands.
- If the template is archived, the category crumb keeps the current `status` filter in its link so returning does not silently change the result set.
- On a pinned snapshot, a fourth non-link segment is appended: `v3 (historical)`.
- Separator is `/` (text, `aria-hidden="true"`), 8 px horizontal padding. The trail truncates from the middle with `…` at < 640 px, preserving the current page name.

### 3.4 Deep-link rules

1. Any URL in §2.2 MUST render the same content for the same authenticated role, including a fresh browser and a private window.
2. A shared Detail URL opens the **current** version at the named tab. It never opens a pinned snapshot unless the path says `versions/{version}`.
3. A shared `/t?...` URL opens with the exact result set, page, and sort. If the result set is now empty (templates archived since), show `EmptyState` with "Filters restored from link" and a one-click **Clear filters**.
4. An archived template opened by direct link renders normally with `StatusBadge` = Archived and an `ArchivedBanner`: "This template is archived. It is hidden from the default gallery." Links are never broken by archiving.
5. Read URLs are public (Architecture §6.1), so a signed-out visitor sees any gallery or detail URL. A write URL (`/t/{slug}/edit`) without an admin session returns `unauthenticated` (401) and redirects to sign-in; after sign-in the user returns to that exact URL. `return_to` is server-validated to a same-origin path.
6. The preview iframe is sandboxed (`sandbox=""` — no `allow-scripts`, no `allow-same-origin`; `srcdoc`; `referrerpolicy="no-referrer"`, Architecture §8.2) and MUST NOT be deep-linkable as a top-level page. There is no raw-HTML route in v1: `html` is only ever rendered as text in the Source tab, and export is a downloaded `.html` attachment built from the version payload (§8.5).
7. 404s preserve the attempted URL in `NotFoundPage` so Alon can see the typo.

### 3.5 Global keyboard model

Shortcuts are active only when focus is not inside a text field, combobox, or the preview iframe, except where noted. `?` opens `ShortcutSheet` from anywhere, listing these plus the screen-specific keys in §5.

| Key | Action | Notes |
|---|---|---|
| `/` | Focus `SearchInput` (Gallery) or open `SearchPalette` elsewhere | Never fires inside a text field |
| `⌘K` / `Ctrl+K` | Open `SearchPalette` | Toggles closed on second press |
| `g` then `g` | Go to Gallery | 600 ms chord window |
| `g` then `s` | Go to System health | — |
| `?` | Open `ShortcutSheet` | `Esc` closes |
| `Esc` | Close the topmost overlay/menu | Does not navigate away from a page |
| `⌘\` / `Ctrl+\` | Toggle `CategoryRail` (≥1024 px) | Persists preference |
| `Tab` / `Shift+Tab` | Move focus | Skip link is the first stop on every page |
| `⌘F` / `Ctrl+F` | Browser find | Never intercepted |

---

## 4. User flows

### F1 — Land & orient (first visit, empty library)

```mermaid
flowchart TD
    A["Alon opens /"] --> B{"Admin session?"}
    B -- "No" --> C["Reads are public: gallery renders; Edit actions hidden"]
    B -- "Yes" --> D["AppShell renders: TopBar, CategoryRail, SkeletonGrid"]
    D --> E{"Templates visible?"}
    E -- "No, library empty" --> F["EmptyState: No templates yet"]
    F --> G["Primary: Copy ingest example"]
    F --> H["Secondary: Open System health"]
    G --> I["Toast: Ingest example copied"]
    H --> J["/system shows Service status + empty IngestEventTable"]
    E -- "Yes, first page" --> K["TemplateGrid, newest first, 24 cards"]
    K --> L{"Knows the category?"}
    L -- "Yes" --> M["CategoryRail or CategoryChip narrows the set"]
    L -- "No" --> N["SearchInput or GlobalSearchTrigger"]
    M --> O["Open a TemplateCard"]
    N --> O
    O --> P["Detail /t/slug/preview"]
```

**Steps**

1. Request `/`; reads are public (Architecture §6.1), so the gallery renders for a signed-out visitor; only Curate actions depend on the admin session.
2. Render `AppShell` immediately: chrome paints before data. `SkeletonGrid` occupies the exact card geometry (no layout shift).
3. Data resolves. `page.total` 0 → `EmptyState` (library variant). Otherwise → `TemplateGrid` page 1, `sort=updated_at`, archived excluded.
4. Orientation cues appear without a tour: `ResultCount` ("137 templates"), `CategoryChip` row with counts, `SystemStatusDot` in chrome.
5. User narrows via rail/chip or searches; either path lands in F2.
6. Card activation (click, `Enter`, or `o`) → Detail preview tab.

**Decision points**

| ID | Condition | Branch | Rationale |
|---|---|---|---|
| D1 | Admin session absent | Gallery renders read-only; `Edit details` hidden | Reads are public; the 403 state is only for an authenticated session lacking the admin role. |
| D2 | Zero templates in library | Ingest-oriented empty state | The only useful action when nothing exists is to help an agent publish. |
| D3 | Templates exist but all archived | Populated gallery with archived hidden + hint | Do not show "empty library" when data exists; show "0 active templates, 3 archived → Show archived". |
| D4 | User knows the category | Rail/chip path | Rail is the fastest single-click filter at 5,000 rows. |

---

### F2 — Find a template (search / filter / paginate)

```mermaid
flowchart TD
    A["Focus SearchInput or open SearchPalette"] --> B["Type query"]
    B --> C{"250 ms debounce elapsed?"}
    C -- "No" --> B
    C -- "Yes" --> D["Fetch /api/v1/templates?q=..."]
    D --> E{"Request ok?"}
    E -- "No" --> F["Inline ErrorState under toolbar, keep last results"]
    F --> R["Retry"]
    R --> D
    E -- "Yes" --> G{"page.total > 0?"}
    G -- "No" --> H["EmptyState: No templates match query"]
    H --> H1{"Typo or too narrow?"}
    H1 -- "Typo" --> I["Suggestion chips from categories and tags"]
    H1 -- "Filters too narrow" --> J["Clear filters keeps query"]
    I --> B
    J --> D
    G -- "Yes" --> K["Grid updates, ResultCount announced"]
    K --> L{"Refine?"}
    L -- "Category" --> M["/t?category=..."]
    L -- "Tag or agent" --> N["FilterBar chips"]
    L -- "Status incl. archived" --> O["StatusFilter"]
    L -- "Sort" --> P["SortSelect"]
    M --> Q["Page resets to 1, URL replaced"]
    N --> Q
    O --> Q
    P --> Q
    Q --> D
    K --> S{"More than one page?"}
    S -- "Yes" --> T["PaginationBar: next / page jump"]
    T --> U["/t?...&page=2"]
    S -- "No" --> V["Open card"]
    U --> V
```

**Steps**

1. Focus lands in `SearchInput` via click, `/`, or `⌘K` (palette). The field shows placeholder "Search name, subject, or description".
2. Keystrokes debounce 250 ms; in-flight requests are aborted by the next keystroke (`AbortController`). Previous results stay visible at 60% opacity with a 2 px indeterminate `ProgressBar` under `GalleryToolbar`.
3. Results replace the grid. `ResultCount` updates and is announced through the polite live region once per settled query.
4. Filter changes reset `page` to 1, append a removable `Chip` to `ActiveFilterChips`, and push a single history entry.
5. Pagination: `PaginationBar` derives "Page 2 of 6" from `page.number` and `ceil(page.total / page.size)`, with Next enabled only while `page.has_more`. Deep-linked page numbers restore the exact set.
6. Zero results: `EmptyState` names the query, offers up to 3 suggestion chips derived from category/tag vocabulary, and separates **Clear filters** from **Clear search** — two distinct actions, never one ambiguous "reset".

**Decision points**

| ID | Condition | Branch | Rationale |
|---|---|---|---|
| D1 | Query < 2 characters | No request; helper text "Type at least 2 characters" | Avoids a full-table scan and a flash of all results. |
| D2 | Request fails | Keep last good results + inline error + Retry | Never blank a working result set because a refetch failed. |
| D3 | Zero results with filters and query | Offer both clear actions, count each active filter | Users cannot tell which constraint killed the result. |
| D4 | Page > last page after filtering | API clamps; when `page.number` differs from the request, replace the URL and show a one-time notice | Prevents an empty page that looks like data loss. |
| D5 | Query matches 1 result | Auto-focus is **not** taken; show "1 template" and keep grid | Stealing focus mid-typing is hostile. |

---

### F3 — Inspect & trust (detail, tabs, version history)

```mermaid
flowchart TD
    A["Activate TemplateCard"] --> B["/t/slug/preview: header + PreviewFrame"]
    B --> C{"Preview iframe loaded?"}
    C -- "Yes" --> D["Rendered email at 600 px"]
    C -- "Timeout 4 s" --> E["PreviewFallback: didn't finish rendering"]
    E --> E1["Primary: Open Source tab"]
    C -- "Sandbox/CSP blocked" --> F["PreviewFallback: blocked for safety"]
    F --> F1["Explain scripts/remote content stripped"]
    D --> G{"Trust established?"}
    G -- "Check merge vars" --> H["Variables tab: table + examples"]
    G -- "Check history" --> I["Versions tab: timeline"]
    G -- "Read markup" --> J["Source tab: line-numbered HTML"]
    G -- "Check provenance" --> K["MetaPanel: agent, hash, timestamps"]
    H --> L{"Missing required variable?"}
    L -- "Yes" --> M["Inline note: 1 required variable has no example"]
    L -- "No" --> N["Copy manifest or download"]
    I --> O{"Compare with older version?"}
    O -- "Yes" --> P["Open /t/slug/versions/n snapshot"]
    P --> Q["Banner: viewing v3, historical. Back to latest"]
    O -- "No" --> N
    J --> R["Copy HTML or wrap toggle"]
    K --> N
    N --> S["F4 Export and hand off"]
```

**Steps**

1. Card activation navigates to `/t/{slug}/preview`. Header renders from the template list payload immediately (name, status, version, agent) while the version body streams.
2. `PreviewFrame` mounts with `title="Preview of {name}, version {n}"`, fixed 600 px email width, scaled to fit the pane (CSS transform, never an iframe resize loop). A `PreviewToolbar` sits above it.
3. Tab switch is instant client-side navigation: `/t/{slug}/source`, `/variables`, `/versions`. Each tab is deep-linkable and has its own loading skeleton.
4. Versions tab lists immutable publishes with version, timestamp, `source_agent`, subject, content hash short form, and variable delta vs the previous version ("+1 added, 1 changed").
5. Selecting an older version opens `/t/{slug}/versions/{version}` — a read-only snapshot with `HistoricalVersionBanner` and **Back to latest**. No rollback action exists in v1; exporting the old HTML is the supported path.
6. Provenance check: `MetaPanel` exposes `source_agent`, `content_hash` (12-char short + copy full), `created_at`, `updated_at`, `current_version_id` (copy), `slug` (copy).

**Decision points**

| ID | Condition | Branch | Rationale |
|---|---|---|---|
| D1 | Preview fails to load within 4 s | Timeout fallback with Source as primary action | Silence is the worst outcome; a blank white frame reads as "the template is broken". |
| D2 | Preview blocked by sandbox/CSP | Explain **why** and what was stripped | Trust requires the UI to distinguish "safe but unrenderable" from "broken". |
| D3 | Template archived | Render normally + archived banner + Restore action | Archive is not deletion; inspection must remain possible. |
| D4 | Pinned version = current | Redirect to the non-pinned tab URL | Avoid two URLs for identical content. |
| D5 | Version `n` doesn't exist | 404 page variant "Version not found" with link to `/t/{slug}/versions` | Silent clamping would misrepresent history. |
| D6 | `variables` empty | Explain no declared merge vars | Absence is information, not a bug. |

---

### F4 — Export & hand off (download, copy HTML, copy manifest)

```mermaid
flowchart TD
    A["ExportMenu from Detail or CardMenu"] --> B{"Which action?"}
    B -- "Download HTML" --> C["GET /api/v1/templates/slug/versions/{version} → Blob download"]
    C --> D{"Response ok?"}
    D -- "Yes" --> E["File: slug-vN.html. Toast: downloaded"]
    D -- "No" --> F["Toast error with request id + Retry"]
    B -- "Copy HTML" --> G["navigator.clipboard.writeText"]
    G --> H{"Clipboard allowed?"}
    H -- "Yes" --> I["Toast: HTML copied, vN, size"]
    H -- "No" --> J["Select-all in hidden textarea + toast instruction"]
    J --> K["User presses Cmd/Ctrl+C"]
    B -- "Copy manifest" --> L["Build manifest.v1 JSON client-side"]
    L --> M["Clipboard write"]
    M --> N["Toast: Manifest copied, JSON, size"]
    B -- "Preview manifest" --> O["ManifestPreviewDialog: read-only JSON"]
    O --> P["Copy from dialog"]
    E --> Q["Hand off to sender tooling"]
    I --> Q
    N --> Q
```

**Steps**

1. `ExportMenu` opens from `DetailActions` (primary split button "Export ▾") or `CardMenu` → "Export". It lists: Download HTML, Copy HTML, Copy manifest, Preview manifest (desktop only in the card menu; all items on Detail).
2. **Download HTML** fetches `GET /api/v1/templates/{slug}/versions/{version}` (for the current version the detail payload is already in memory), then saves `html` verbatim — Architecture §8.5, no rewriting — as a `Blob` with `type: text/html; charset=utf-8` and filename `{slug}-v{version}.html`. §6.1 has no dedicated download route. Toast: "Downloaded welcome-email-v4.html (18.2 KB)".
3. **Copy HTML** writes the exact stored HTML (no reformatting, no injected comment). Toast names version and byte size, because "copied" alone does not answer "which version?".
4. **Copy manifest** writes `manifest.v1` (Open Questions 4): `{schema, slug, name, version, subject, preheader, variables[], content_hash, source_agent, exported_at}`. Missing `plain_text` is omitted, not `null`.
5. Clipboard denial (permissions, insecure context) is a designed path: select the text in an off-screen but focusable `<textarea>`, focus it, and tell the user to press `⌘C`/`Ctrl+C`. Never fail silently.
6. From a pinned snapshot, export always uses that version and the menu label says "Download v3 HTML", not "Download HTML".

**Decision points**

| ID | Condition | Branch | Rationale |
|---|---|---|---|
| D1 | Export from card | Export current version only, no menu of versions | Cards are for triage; version choice belongs on Detail. |
| D2 | Clipboard denied | Selection fallback with explicit key instruction | Silent failure destroys trust in the artifact. |
| D3 | Export from historical snapshot | Filename and labels carry `v{n}` | Prevents shipping a stale version by accident. |
| D4 | Template archived | Export remains enabled | Archived templates are legitimate source material. |

---

### F5 — Curate (rename, retag, categorize, archive, restore)

```mermaid
flowchart TD
    A["CurateButton on Detail, or CardMenu > Edit details"] --> B["/t/slug/edit: CurateModal over Detail"]
    B --> C["Focus NameField, form pre-filled"]
    C --> D{"User edits fields"}
    D --> E{"Save or discard?"}
    E -- "Esc / backdrop / Cancel" --> F{"Dirty?"}
    F -- "No" --> G["Close modal, history back"]
    F -- "Yes" --> H["UnsavedChangesDialog: Discard / Keep editing"]
    H -- "Keep editing" --> D
    H -- "Discard" --> G
    E -- "Save / Cmd+Enter" --> I{"Client validation"}
    I -- "Invalid" --> J["Inline FormError + focus first invalid field"]
    J --> D
    I -- "Valid" --> K["PATCH /api/v1/templates/{slug}"]
    K --> L{"Server ok?"}
    L -- "No" --> M["Form-level error, values preserved, Retry"]
    M --> D
    L -- "Yes" --> N["Optimistic update already applied: badge, title, tags"]
    N --> O["Toast: Changes saved"]
    O --> P["Close modal, replace history"]
    B --> Q["ArchiveButton"]
    Q --> R["ConfirmDialog: Archive template?"]
    R -- "Cancel" --> B
    R -- "Archive" --> S["status=archived, badge updates, toast with Undo 5s"]
    S --> T["Undo restores previous status"]
    B --> U["Restore from archived banner"]
    U --> V["status=active, toast Restored to Active + Undo"]
```

**Steps**

1. Curate opens from `DetailActions` → "Edit details" or `CardMenu` → "Edit details". Route is `/t/{slug}/edit`; the modal renders over the retained Detail content (no data refetch of the page behind it).
2. Form fields: `NameField` (required, ≤ 120 chars), `DescriptionField` (≤ 500 chars, live counter), `CategorySelect` (combobox: existing categories + free text, normalized to kebab-case), `TagInput` (≤ 10 tags, each ≤ 32 chars, case-insensitive dedupe), `StatusSelect` (segmented draft / active / archived).
3. `CurateNotice` states the boundary: "HTML, subject, and variables come from the publishing agent. Editing metadata never changes a version."
4. Validation is inline on blur and on submit; the first invalid field receives focus; the footer never disables Save to hide the reason — it stays enabled and explains.
5. Save sends only changed fields (PATCH). The optimistic update flips the badge/title immediately; on failure the previous values are restored and the form keeps the user's edits so nothing is retyped.
6. Archive from Detail or card: `ConfirmDialog` (explicit, because it removes the item from the default gallery). Result toast carries **Undo** for 5 s. Restore is one click from the archived banner — no dialog, because it is the safe direction.
7. Closing the modal calls history back to the prior tab, preserving tab and filters.

**Decision points**

| ID | Condition | Branch | Rationale |
|---|---|---|---|
| D1 | No changes | Save disabled with tooltip "No changes yet" | Avoid empty writes and ambiguous success. |
| D2 | Dirty + Esc/backdrop | UnsavedChangesDialog | Backdrop clicks are accidental far more often than intentional. |
| D3 | Duplicate tag differing only by case | Fold into existing token, flash the token | Prevents near-duplicate taxonomy at 5,000 rows. |
| D4 | Archive a template the user is viewing | Confirm, then keep Detail open with archived banner | Navigating away after archiving loses the undo affordance. |
| D5 | Save fails with 400 `invalid_request` | Field-level error from `error.details.field` | Actionable beats generic "couldn't save"; names are not unique and a PATCH cannot produce a slug race (`conflict` is agent-only). |

---

### F6 — Confirm an agent publish landed

```mermaid
flowchart TD
    A["Agent: POST /api/v1/templates with API key + idempotency key"] --> B{"Auth + schema valid?"}
    B -- "No" --> C["4xx: error.code + request_id; no IngestEvent version created"]
    C --> C1["UI: /system ingest row Result=Rejected with code"]
    B -- "Yes" --> D{"content_hash matches current version?"}
    D -- "Yes" --> E["200: no new version. Result=Duplicate"]
    D -- "No, new content" --> F{"Idempotency key seen before?"}
    F -- "Yes, same payload" --> G["200: replay same response. Result=Duplicate"]
    F -- "No" --> H["201: append TemplateVersion vN+1, refresh thumbnail"]
    H --> I["UI notice: agent reports success"]
    I --> J["Alon opens /system#ingest-events"]
    J --> K["IngestEventTable row: template, vN+1, source_agent, received_at, bytes"]
    K --> L{"Result?"}
    L -- "Accepted" --> M["Open template -> preview vN+1"]
    L -- "Duplicate" --> N["Row explains: no new version, hash unchanged"]
    L -- "Rejected" --> O["Accordion: error code, message, request_id, payload_bytes"]
    M --> P{"Preview renders?"}
    P -- "Yes" --> Q["Trust confirmed: hash, agent, time match the claim"]
    P -- "No" --> R["Source tab + report request_id"]
    Q --> S["Export or curate; done"]
    O --> T["Copy request_id, send back to agent owner"]
```

**Steps**

1. Agent publishes out-of-band. Nothing in the UI is required for the write to succeed; that is the product's seam.
2. Alon verifies in `/system#ingest-events`, not by trusting the agent's chat message. The ledger is the evidence: `received_at`, `source_agent`, `version_id`, `payload_bytes`, result.
3. **Accepted**: row links to `/t/{slug}/versions/{version}`; opening it shows the new version, the `content_hash` short form, and a banner "v4 published by lifecycle-agent · 12s ago".
4. **Duplicate**: the row says "No new version — identical `content_hash`". This is the expected outcome of a retried publish and must not look like an error. The link still goes to the template, at the existing version.
5. **Rejected**: inline accordion exposes `error.code`, human message, `request_id` (copy button), `payload_bytes`, and never the API key. The fix belongs to the agent; the UI's job is to make the failure legible.
6. If Alon already has the Detail page open when a version lands, a `StaleVersionBanner` appears after the next background check: "A newer version (v5) was published 8s ago — Refresh". The page does **not** auto-swap content under the reader; that would invalidate whatever they were about to copy.
7. Auto-refresh on `/system` runs every 30 s while visible, pauses when `document.hidden`, and can be paused manually (`PauseRefreshToggle`).

**Decision points**

| ID | Condition | Branch | Rationale |
|---|---|---|---|
| D1 | Publish rejected | Ledger row + copyable request id | The UI cannot fix agent input, but it can make the loop short. |
| D2 | Duplicate publish | Explicit "no new version" language | Agents retry; ambiguity here causes duplicate hunting. |
| D3 | New version while Detail is open | Banner + manual refresh, no auto-swap | Never mutate the artifact under a user who is about to copy it. |
| D4 | Thumbnail refresh failed but publish succeeded | Card shows monogram fallback; publish stays successful | Thumbnail is decoration, not the contract. |

---

## 5. Screen specs

Naming rule for every inventory table: `Component | Variant | Content | Behavior`.

### 5.1 Gallery

**Purpose.** Answer "what do I have, and what should I open?" in one screenful. Default landing for `/`, all filtered and paginated states, and search results.

**Route.** `/` and `/t?q=&category=&tag=&status=&source_agent=&sort=&page=&size=`.

**Layout regions (named, top to bottom):** `AppShell` → `TopBar` → `CategoryRail` + `ContentRegion` → `GalleryHeader` → `GalleryToolbar` (contains `SearchInput`, `SortSelect`, `ViewToggle`) → `FilterBar` (contains `StatusFilter`, active `Chip`s, `ClearFiltersButton`, `ResultCount`) → `TemplateGrid` → `PaginationBar`. `ToastHost` overlays bottom-right.

| Component | Variant | Content | Behavior |
|---|---|---|---|
| `GalleryHeader` | default | h1 "Templates"; subline "Every template your agents have published." | Static; no filter state. |
| `SearchInput` | default / with-clear | Placeholder "Search name, subject, or description"; search icon; `Kbd` hint `/` | Debounced 250 ms; clear button returns focus to input; `Esc` clears when focused and non-empty, otherwise blurs. |
| `SortSelect` | default | Options: Recently updated (default → `updated_at`), Recently created (`created_at`), Name A–Z (`name`) | Native select; changing resets `page=1`; writes `sort` only when non-default (Architecture §6.1). |
| `ViewToggle` | segmented: Grid / List | Two icon buttons + tooltip | Persists in `localStorage` under `tg.view`; does not affect URL. Default Grid. |
| `CategoryChip` | default / selected / with-count | Category name + count | Single-select; clicking the selected chip clears the category. Mirrors `CategoryRail`. |
| `StatusFilter` | segmented: Active + Draft / Archived / All | Counts per segment in tooltip | Default "Active + Draft" requires repeated `status` params (OR-combined); "Archived" sets `status=archived`; "All" omits `status`. See Open Questions 1 for the fallback until the API accepts repeated `status`. |
| `TagFilter` | popover with checkbox list + search | Top 20 tags by frequency; "Show all" | Multi-select; produces repeated `tag` params; selected tags become removable `Chip`s. |
| `AgentFilter` | popover with checkbox list | Distinct `source_agent` values, alphabetized (facets endpoint pending — Open Questions 3) | Multi-select; repeated `source_agent` params, OR-combined (Architecture §6.1); hidden when only one distinct agent exists. |
| `Chip` | removable | Filter label + value + × | Remove calls the same state change as unchecking; focus moves to the next chip or the filter trigger. |
| `ClearFiltersButton` | ghost | "Clear filters" | Visible only when ≥ 1 filter is active; keeps `q`; resets `page`, `status` to default; announces "Filters cleared". |
| `ResultCount` | default / pending | "`page.total` templates · page `page.number` of `ceil(page.total / page.size)`"; "1 template" singular | `aria-live="polite"`; while fetching shows the previous `page.total` at 60% opacity plus `Spinner` 12 px. |
| `TemplateGrid` | grid / list; 1–4 columns | `TemplateCard` collection | Roving tabindex; arrow keys move between cards; `Home`/`End` jump to first/last. |
| `TemplateCard` | default / archived / skeleton | See §7 | Whole card is one link to `/t/{slug}/preview`; card menu and quick export are nested buttons outside the link target. |
| `SkeletonGrid` | 6 / 12 tiles | Card-shaped blocks: thumb, title, 2 lines, meta | Matches final card height ±0 px; `aria-busy="true"` on the grid; no shimmer under reduced motion. |
| `EmptyState` | library-empty / no-results / no-archived | Icon, heading, body, up to 2 actions | Focus moves to the heading (`tabindex="-1"`) after a settled empty result. |
| `ErrorState` | inline / full | Heading, body, "Try again", request id in `<details>` | Retains last successful results when inline. |
| `PaginationBar` | numbered / compact | Prev, page numbers (window of 5 + first/last), Next, "Page X of Y" | Prev disabled at `page.number = 1`, Next disabled when `page.has_more = false`; page count is `ceil(page.total / page.size)`. `PageSizeSelect` (24/48/96) sits at the right; changing size resets `page=1`. |
| `FilterDrawer` | mobile | Same controls as `FilterBar` + `CategoryChip` list | Opens from a "Filters (n)" button < 1024 px; focus trap; applies immediately; `Esc` closes. |
| `PageSizeSelect` | default | 24 (default) / 48 / 96 (API max 100) | Writes `size`; announce new `page.total`. |

**States**

| State | What the user sees | Rules |
|---|---|---|
| `loading` | Chrome + `SkeletonGrid` (12 tiles at ≥1280, 6 below) + toolbar in place | No full-page spinner. Skeletons occupy identical geometry. |
| `empty` (library) | `EmptyState` library variant: "No templates yet" + ingest example + System health | Only when `page.total = 0` with **no** filters and no query. |
| `empty` (filtered) | `EmptyState` no-results: names query and filter count; suggestion chips; Clear search / Clear filters | `page.total = 0` with filters or query. |
| `error` | `ErrorState` inline above grid, last results retained at 60% opacity, Retry | If no previous results, a centered `ErrorState` full variant. `internal` (500) / `service_unavailable` (503) show the envelope's `request_id`. |
| `populated` | Grid, result count, pagination | Default and filtered. |
| `long content` | Card titles clamp to 2 lines; descriptions clamp to 2; tags show 3 + "+N"; category truncates with tooltip | Grid rows stay equal height; no card grows beyond 320 px. |
| `permission denied` | Read-only chrome: Curate controls hidden/disabled | Reads are public, so anonymous and read-only visitors see the full gallery; a write without the admin session is `unauthenticated` (401) → sign-in. |
| `pending refetch` | Previous results 60% opacity + 2 px `ProgressBar`; count shows `Spinner` | Do not unmount results on refetch (no skeleton flash). |

**Interactions**

- Card click / `Enter` / `o` → Detail preview.
- `CardMenu` (⋯, visible on hover/focus, always in tab order) → Edit details, Copy HTML, Copy manifest, Archive/Restore, Copy link.
- Hover or keyboard focus on a card ≥150 ms prefetches the Detail route chunk and the thumbnail 2× asset.
- Clicking the active category chip clears it; clicking a breadcrumb category on Detail applies `category` and resets status to the stored value.
- Scroll position is restored on Back; the focused card is restored and scrolled into view.

**Keyboard shortcuts**

| Key | Action |
|---|---|
| `/` | Focus `SearchInput` (when not already in a field) |
| `⌘K` / `Ctrl+K` | Open `SearchPalette` |
| `j` / `k` or `↓` / `↑` | Move focus through cards in visual order |
| `Home` / `End` | First / last card |
| `Enter` | Open focused card |
| `e` | Export menu for focused card |
| `c` | Curate focused card |
| `[` / `]` | Previous / next page |
| `Esc` | Clear focus / close popover |
| `?` | `ShortcutSheet` |

---

### 5.2 Detail

**Purpose.** Prove what the template is and that it renders, then hand it off. This is the trust screen; the preview gets the most space.

**Route.** `/t/{slug}/{preview|source|variables|versions}`, snapshot at `/t/{slug}/versions/{version}`, curate overlay at `/t/{slug}/edit`.

**Layout regions:** `TopBar` → `BreadcrumbBar` → `DetailHeader` (`TitleBlock`, `StatusBadge`, `VersionPill`, `DetailActions`) → `TabBar` → two-column body: `TabPanel` (fluid) + `MetaPanel` (320 px, sticky at ≥1024 px). `ExportMenu` popover and `ManifestPreviewDialog` overlay from `DetailActions`.

#### 5.2.1 Header (all tabs)

| Component | Variant | Content | Behavior |
|---|---|---|---|
| `BreadcrumbBar` | 3–4 levels | Gallery / Category / Name (/ v3 historical) | Per §3.3; last segment `aria-current="page"`. |
| `TitleBlock` | default / long | `name` (h1, 2-line clamp, tooltip full), `subject` as subhead with prefix "Subject:" | Subject truncates at 2 lines; copy button appears on hover/focus. |
| `StatusBadge` | draft / active / archived | Dot + label | Tooltip explains meaning (§7.4). Not interactive on Detail. |
| `VersionPill` | current / historical | "v4" / "v3 · historical" | Links to Versions tab; tooltip "Version 4 · published 2h ago by lifecycle-agent". |
| `DetailActions` | default | Primary split: "Export ▾"; secondary "Edit details"; overflow: Archive/Restore, Copy link | `ExportMenu` opens on click/`Enter`; archive requires confirmation. |
| `MetaPanel` | default / compact | `MetaList` rows: Status, Category, Tags, Source agent, Current version, Content hash, Created, Updated, Slug, Template ID | Each value has a copy button where copyable; hash shown as 12 chars + copy full; panel collapses to an accordion under content < 1024 px. |

#### 5.2.2 Preview tab

| Component | Variant | Content | Behavior |
|---|---|---|---|
| `PreviewToolbar` | default | `ViewportToggle` (Desktop 600 px / Mobile 375 px), `ThemeToggle` (Light chrome / Dark chrome), `RefreshPreviewButton`, `OpenSourceLink` | Viewport scales the frame; does **not** rewrite template CSS. Theme toggle themes the surrounding chrome only. "Open source" switches to the Source tab client-side; there is no raw-HTML route. |
| `PreviewFrame` | loaded / loading / empty | Sandboxed `<iframe srcDoc={preview_html}>` (sanitized at ingest, Architecture §8.1 — never the raw `html`) with `title="Preview of {name}, version {version}"`, `sandbox=""`, `referrerpolicy="no-referrer"`, width 600 px (desktop) or 375 px (mobile), height = tab panel height (min 640 px, max viewport − 220 px), scaled down to fit with a floor of 0.65 | Lazy-mounted when the tab becomes active; `onload` swaps skeleton for content; the email scrolls **inside** the frame (height cannot be measured cross-origin, so the frame never auto-grows); below 0.65 scale the frame scrolls horizontally instead of shrinking text further. |
| `PreviewFallback` | timeout / blocked / script-stripped | Heading, cause, "Open Source" primary, "Keep waiting" secondary, "Report a problem" tertiary | Timeout at 4 s; "Keep waiting" dismisses the fallback and keeps the loading state for another 10 s; blocked state explains sandbox rules in one sentence. |
| `SourceTab` | see 5.2.3 | — | — |

**States**

| State | What the user sees |
|---|---|
| `loading` | Header from cached list data; `PreviewFrame` skeleton with 600 px width and a centered `Spinner` + "Rendering preview…". |
| `empty` | `html` present but body renders empty → preview shows an inline empty notice *inside* the frame area: "This version renders no visible content. Open Source to inspect." Never a bare white void. |
| `error` | `PreviewFallback` timeout/blocked with cause and Source escape hatch; header actions stay usable. |
| `populated` | Rendered email, toolbar, tabs, meta panel. |
| `long content` | Frame height stays viewport-bound and the email scrolls inside it; `PreviewToolbar` sticks to the top of the tab panel; horizontal scroll appears below 0.65 scale. |
| `permission denied` | Reads are public: preview is fully available to anonymous/read-only visitors and only `Edit details` is hidden. A write without the admin session is `unauthenticated` (401) → sign-in. |
| `historical` | `HistoricalVersionBanner` above content: "Viewing v3, published {date}. Not the current version." Actions: Back to latest, Export v3. |

#### 5.2.3 Source tab

| Component | Variant | Content | Behavior |
|---|---|---|---|
| `SourcePane` | html / plain-text | Segmented switch "HTML" (`html`, verbatim) / "Plain text" (`plain_text`; disabled with tooltip when null) | Preserves exact bytes; no format-on-display; `html` is capped at 512 KB by ingest (§9.2). |
| `CodeBlock` | wrapped / unwrapped | Line numbers, monospace 13/20, horizontal scroll when unwrapped | Renders as text, never `innerHTML`; copy copies raw source. |
| `CopyButton` | default / copied | "Copy HTML" → "Copied" for 2 s | Toast includes byte size and version. |
| `WrapToggle` | on / off | "Wrap lines" | Persists in `localStorage`; default off. |
| `SourceMetaLine` | default | "{bytes} · {lines} lines · sha256 {12}" | Copy hash on click. |

**States:** `loading` (code skeleton: 24 shimmer lines at 40% width jitter) · `empty` (should not occur; if `html` is empty show "This version has no stored HTML" + link to System health) · `error` (fetch failed → `ErrorState` with Retry, keep header) · `populated` · `long content` (200k+ chars: render first 3,000 lines with "Show all" to avoid freezing; search via browser find after expand) · `permission denied` (same as 5.2.2).

#### 5.2.4 Variables tab

| Component | Variant | Content | Behavior |
|---|---|---|---|
| `VariablesTable` | table / cards (<768) | Columns: Name, Required, Example, Type hint, Copy | Monospace names; required renders a `Badge` "required"; missing example renders "—" with a subtle warning icon. |
| `VariablesEmpty` | default | "No variables declared" + explanation that tokens may be hard-coded | Includes "Copy manifest" so the absence is still exportable. |
| `VariableCopy` | icon button | Copies `{{name}}` in the documented delimiter | Tooltip "Copy token". |

**States:** `loading` (3 skeleton rows) · `empty` (`VariablesEmpty`) · `error` (inline error with Retry) · `populated` · `long content` (>30 variables: sticky header, vertical scroll within 480 px, count in heading "42 variables") · `permission denied`.

#### 5.2.5 Versions tab

| Component | Variant | Content | Behavior |
|---|---|---|---|
| `VersionTimeline` | list | Newest first; each `VersionRow`: version, published date, `source_agent`, subject, hash short, variable delta, "Current" badge on latest | Row click → `/t/{slug}/versions/{version}`; keyboard roving tabindex. |
| `VersionRow` | current / historical | As above | Current row is not a link (already there) — it links to the current preview instead. |
| `VersionMeta` | inline | "+1 var · 1 changed" or "No variable changes" | Tooltip lists names. |

**States:** `loading` (5 skeleton rows) · `empty` ("No versions recorded" + link to System health — this indicates a data fault) · `error` (Retry) · `populated` · `long content` (cursor pagination via `pagination.next_cursor`/`has_more`; "Load older versions" passes the opaque cursor back verbatim — no page numbers or size control) · `permission denied`.

#### 5.2.6 Pinned snapshot (`/t/{slug}/versions/{version}`)

**Purpose.** Immutable inspection of one publish. **Regions:** `HistoricalVersionBanner` + `DetailHeader` (title + `VersionPill` historical + Export v{version}) + two-pane preview (`PreviewToolbar` + `PreviewFrame`) | `SourcePane` at ≥1280, stacked below. No tabs: a snapshot shows preview and source together because "what changed" is the question. **States:** same six as Detail, plus `not-found` (`not_found`, 404) → "Version 4 doesn't exist for this template" with link to `/t/{slug}/versions`. **Keyboard:** `Esc` → back to Detail versions; `e` → export menu.

#### 5.2.7 Detail interactions and keyboard shortcuts

- Tab clicks and arrow keys navigate client-side without a full reload; the header never re-renders on tab change.
- `PreviewFrame` is mounted on first Preview activation and then kept alive (hidden) across tab switches, preserving scroll position.
- Hovering the `VersionPill` previews the publish timestamp and agent in a tooltip; clicking navigates to Versions.
- `MetaPanel` values with a copy button show the button on hover **and** on keyboard focus inside the row.
- Leaving with unsaved Curate changes is guarded globally, not only by the modal's Esc handler.

| Key | Action |
|---|---|
| `1` / `2` / `3` / `4` | Switch to Preview / Source / Variables / Versions |
| `←` / `→` | Previous / next tab (WAI-ARIA tabs pattern) |
| `e` | Open `ExportMenu` |
| `c` | Open Curate (`/t/{slug}/edit`) |
| `[` / `]` | Previous / next template in the result set the user arrived from |
| `j` / `k` | Move through `VersionTimeline` rows (Versions tab only) |
| `Enter` | Open the focused version snapshot |
| `⌘C` / `Ctrl+C` | Native copy of selected text; `CopyButton` otherwise |
| `Esc` | Close menu/popover; on a snapshot, return to `/t/{slug}/versions` |
| `g` then `g` | Go to Gallery |
| `?` | `ShortcutSheet` |

### 5.3 Curate modal

**Purpose.** Change only human-owned metadata; never HTML.

**Route.** `/t/{slug}/edit` (modal over Detail; direct load = full-page `CurateScreen` with identical regions).

**Regions:** `CurateModal` → header (`TitleBlock` "Edit details", close `IconButton`) → `CurateForm` → `CurateNotice` → `CurateFooter` (Cancel, Save). `UnsavedChangesDialog` nests above.

| Component | Variant | Content | Behavior |
|---|---|---|---|
| `CurateModal` | modal / full-page | Dialog panel 560 px, max-height 90vh, scroll body | Focus trap; `Esc` guarded by dirty check; backdrop click guarded. |
| `NameField` | default / error | Label "Name", value, counter "34/120" | Required; trims leading/trailing space; error on blur if empty. |
| `DescriptionField` | default / error | Label "Description", 4-row textarea, counter "210/500" | Optional; preserves newlines; no markdown rendering. |
| `CategorySelect` | combobox | Label "Category"; options from existing categories + "Create “{input}”" | Free text normalized to kebab-case on save; empty allowed → "Uncategorized". |
| `TagInput` | default / full | Label "Tags"; tokens with ×; helper "Up to 10 tags" | `Enter`/`,` commits; `Backspace` on empty removes last; dedupe case-insensitive; per-tag max 32 chars. |
| `StatusSelect` | segmented | Draft / Active / Archived | Archived shows inline hint "Hidden from the default gallery". |
| `CurateNotice` | info | "HTML, subject, and variables come from the publishing agent. Editing metadata never creates a new version." | Static. |
| `FormError` | field / form | Message under field or above footer | Assertive live region; focus first invalid field. |
| `CurateFooter` | default / saving | "Cancel", "Save changes" (primary) | `⌘Enter` saves; Save disabled only when pristine, with tooltip. |
| `UnsavedChangesDialog` | default | "Discard your changes?" + body + "Keep editing" / "Discard" | Discard = destructive button; `Esc` = Keep editing. |

**States**

| State | What the user sees |
|---|---|
| `loading` | Modal opens only after the template payload is present (it is already on Detail), so no loading state for the form. On direct load: skeleton form fields. |
| `empty` | Form fields blank only for `description` and `tags`; placeholders carry the guidance. Never a blank modal with no labels. |
| `error` | Field errors inline; form-level error above the footer with Retry; values preserved. |
| `populated` | Pre-filled values, Save disabled ("No changes yet"). |
| `long content` | Name at 120 chars shows full value in a tall field; tags wrap to 3 rows and the body scrolls; description scrolls internally at 8 rows. |
| `permission denied` | Read-only role: `Edit details` absent; direct URL without a session → `unauthenticated` (401) → sign-in; an authenticated non-admin → `forbidden` (403) "Editing needs the admin account." |
| `saving` | Save button shows `Spinner` + "Saving…", fields stay editable except the submit; success closes and toasts. |

**Interactions.** Focus moves to `NameField` on open. Tag removal is undoable only via retyping (no confirmation). Category free text normalizes on save, not per keystroke. Save runs once (single-flight); the footer keeps the button in a `saving` state until the response lands. Closing returns focus to `CurateButton` on Detail or to the card menu trigger in card context.

| Key | Action |
|---|---|
| `Tab` / `Shift+Tab` | Name → Description → Category → Tags → Status → Cancel → Save |
| `⌘Enter` / `Ctrl+Enter` | Save changes (validates first) |
| `Esc` | Close; guarded by `UnsavedChangesDialog` when dirty |
| `Enter` / `,` | Commit the current tag token |
| `Backspace` (empty input) | Remove the last tag token |
| `↑` / `↓` | Move through `CategorySelect` options |
| `Space` | Toggle `StatusSelect` segment |

### 5.4 Global search + filters

**Purpose.** Two entry speeds for the same index: fast jump (palette) and deliberate narrowing (filters). Both must reach the same result set semantics.

**Routes.** Palette is an overlay with no URL. Results are `/t?q=...`. Filters are URL params on `/` and `/t`.

**Regions:** `SearchPalette` (`PaletteInput`, `PaletteGroup` "Templates" / "Categories" / "Go to", `PaletteResult`, `PaletteEmpty`, `PaletteFooter`); `FilterPanel` (`FilterGroup` "Status", "Category", "Tags", "Source agent"; each with `CheckboxRow`); `ActiveFilterChips`; `FilterDrawer` on small screens.

| Component | Variant | Content | Behavior |
|---|---|---|---|
| `SearchPalette` | default / no-results | Overlay 640 px, top-offset 96 px, backdrop 40% | Opens with `⌘K` or `/`; `Esc` closes and restores focus to trigger. |
| `PaletteInput` | default | Placeholder "Jump to a template, category, or page…" | Combobox semantics (`role="combobox"`, `aria-expanded`, `aria-activedescendant`); 150 ms debounce. |
| `PaletteGroup` | heading | "Templates" (max 5), "Categories" (max 4), "Go to" (System health, Shortcuts) | Groups with `role="group"` + labelled heading. |
| `PaletteResult` | template / category / command | Template: name, status dot, v{n}, agent. Category: name + count. Command: label + `Kbd` | `↑`/`↓` move, `Enter` activates, `⌘Enter` opens in new tab. |
| `PaletteEmpty` | default | "No matches for “{q}”" + "Search all templates" action | `Enter` on the empty state runs the full search. |
| `PaletteFooter` | default | "↑↓ navigate · ↵ open · ⌘↵ new tab · esc close" | Hidden below 640 px. |
| `FilterPanel` | rail / drawer | Four `FilterGroup`s with counts, "Clear all" | Selections apply immediately (no Apply button) except on touch, where the drawer has an "Apply" footer. |
| `ActiveFilterChips` | default | One chip per non-default constraint; the status chip appears only when status differs from Active + Draft. | Removing the last chip restores the default view. |
| `CheckboxRow` | default / checked / disabled-zero | Label + count; zero-count rows disabled with tooltip "No templates" | Counts come from facet counts for the current query (no endpoint yet — Open Questions 3). |

**States**

| State | What the user sees |
|---|---|
| `loading` | Palette: 3 skeleton rows under "Templates". Filter panel: counts replaced by `Spinner` 12 px, checkboxes remain usable. |
| `empty` | Palette `PaletteEmpty`; filtered gallery `EmptyState` no-results. |
| `error` | Palette: "Search is unavailable right now" + Retry; filters: counts show "—" and a tooltip, selections still apply. |
| `populated` | Grouped results, highlighted match substring (mark styling, not bold-only). |
| `long content` | Long template names clamp to 1 line with title tooltip; 40 tags in the filter popover scroll within 320 px with a search field. |
| `permission denied` | Reads are public: the palette works for anonymous and read-only visitors; "Edit" commands are absent. |

**Keyboard:** `⌘K`/`/` open; `↑↓` navigate; `Enter` activate; `⌘Enter` new tab; `Tab` moves from input to results; `Esc` close. In filters: `Space` toggles checkbox, `Esc` closes popover and returns focus to the trigger.

### 5.5 System / health

**Purpose.** Answer "did the agents' writes land, and is ingest healthy?" without a database console.

**Route.** `/system`, anchors `#services`, `#ingest-events`.

**Data dependency.** Architecture §6.1 exposes `/health` and `/health/live` only; the ingest-event ledger, facet/stat aggregates, and per-service detail have no read endpoint yet (Open Questions 3). This screen is specified as the target; until the endpoints land, `HealthSummaryCards` render from `/health` and the ledger is empty.

**Regions:** `HealthSummaryCards` (4 `StatCard`s) → `ServiceStatusList` (`ServiceStatusRow` × 4) → `IngestEventTable` with toolbar (`TimeRangeSelect`, result filter, `LiveIndicator`, `PauseRefreshToggle`) → `PaginationBar`.

| Component | Variant | Content | Behavior |
|---|---|---|---|
| `StatCard` | default / warning | Templates, Versions, Publishes (24h), Rejected (24h); delta vs previous 24h | Clicking Publishes/Rejected filters the table below. |
| `ServiceStatusList` | default | API, Database, Object storage, Thumbnail worker; `StatusDot` + "last checked 12s ago" | Read-only; failed service expands with guidance ("Publishes will still store HTML; thumbnails will be retried"). |
| `IngestEventTable` | table | Received, Template, Version, Source agent, Result (`IngestResultBadge`), Payload bytes, Request ID | Row click opens template; rejected rows expand inline (`EventDetailRow`) with error code, message, request id + copy. |
| `IngestResultBadge` | accepted / duplicate / rejected | "Accepted" / "Duplicate — no new version" / "Rejected" | Duplicate is neutral (gray), not red. |
| `LiveIndicator` | live / paused / stale | "Live · updated 12s ago" | Pulses only when motion is allowed; text carries the state otherwise. |
| `PauseRefreshToggle` | on / off | "Auto-refresh" switch | Default on; pauses automatically when the tab is hidden. |
| `TimeRangeSelect` | select | Last hour / 24 hours (default) / 7 days / 30 days | Writes `range`; table and stat cards both follow. |

**States:** `loading` (4 stat skeletons + 8 table skeleton rows) · `empty` ("No ingest events in this range" + "Widen to 7 days") · `error` (per-section `ErrorState`; a failed stat card does not blank the table) · `populated` · `long content` (request IDs middle-truncated, copy full; table scrolls horizontally at <1280 with sticky first column) · `permission denied` (read-only role sees summary, never API keys; the ingest read endpoint's auth is not yet ratified — Open Questions 3).

**Keyboard:** `r` refresh, `p` pause auto-refresh, `t` focus time range, table rows navigable with `↑↓`/`Enter`.

### 5.6 404 / error pages

**Purpose.** Keep the user inside the product when something is missing or broken; every error page offers a forward action.

**Routes.** `/404` + unmatched paths, `/403`, `/500`, plus in-context variants (version not found, preview failure handled in 5.2.2). Every non-2xx body is `{ error: { code, message, request_id, details? } }` (Architecture §6.2); the UI renders `message` and exposes `request_id`.

**Regions:** `TopBar` (retained) → `ErrorPage` (`ErrorCode`, `ErrorTitle`, `ErrorBody`, `ErrorActions`) → optional "Recent templates" list (3 items, only on 404).

| Component | Variant | Content | Behavior |
|---|---|---|---|
| `ErrorPage` | not-found / forbidden / server | Centered column 520 px, code as overline, h1, body, actions | Does not blame the user; never shows a stack trace. |
| `NotFoundPage` | 404 `not_found` | "That template doesn't exist" + attempted path in `<code>` + "Search templates" (focuses input), "Go to gallery" | Recent templates help recover from a bad slug. |
| `ForbiddenPage` | 403 `forbidden` | "You're signed in as a viewer"; `return_to` preserved | Primary "Back to gallery"; a missing session is handled as `unauthenticated` (401) → sign-in before this page renders. |
| `ServerErrorPage` | 500 `internal` | "Something broke on our side" + `request_id` in `<details>` + Retry, Go to gallery | Retry re-requests the same URL; `service_unavailable` (503) renders the same page with dependency wording. |
| `OfflineBanner` | app-wide | "You're offline. Showing the last loaded page." | Appears above content, `role="status"`; disappears on `online`. |

**States**

| State | What the user sees |
|---|---|
| `loading` | Not applicable — error pages render synchronously from route/auth state, with no blocking fetch. |
| `empty` | Not applicable — an error page always has a code, title, and at least one action. |
| `error` | The page itself; if the error page's own chunk fails, the server-rendered `internal` 500 HTML is shown. |
| `populated` | `ErrorCode`, `ErrorTitle`, `ErrorBody`, `ErrorActions`, and (404 only) 3 recent templates. |
| `long content` | Body is capped at 3 sentences by copy standards; request IDs and paths wrap at hyphens/underscores inside `<code>` rather than overflowing. |
| `permission denied` | `/403` *is* this state: an authenticated session without the admin role (`forbidden`); anonymous reads are allowed, and a missing session on a write is `unauthenticated` (401) → sign-in. |



**Error-code mapping (Architecture §6.3).** The UI never invents a code; each error surface names the code that triggers it.

| UI surface | HTTP | `error.code` |
|---|---|---|
| `NotFoundPage` (unknown slug or path) | 404 | `not_found` |
| Snapshot "Version doesn't exist" | 404 | `not_found` |
| Curate without a session | 401 | `unauthenticated` |
| `ForbiddenPage` (session lacks the admin role) | 403 | `forbidden` |
| Curate field error | 400 | `invalid_request` (field in `details`) |
| Gallery / Detail inline error | 500 | `internal` |
| Gallery / Detail / System dependency outage | 503 | `service_unavailable` |
| System rejected ingest row | 4xx | the row's exact code: `invalid_request`, `missing_idempotency_key`, `unauthenticated`, `invalid_api_key`, `forbidden`, `conflict`, `payload_too_large`, `unsupported_media_type`, `rate_limited` |
| System rejected ingest row (server fault) | 5xx | `internal`, `service_unavailable` |
| Download failure toast | any | the returned code; `request_id` copied into the toast |

§6.2's illustrative body uses `template_not_found`, but the normative §6.3 table lists `not_found`; the UI treats `not_found` as canonical. `rate_limited` (429) reaches the UI only through the ingest ledger — public reads are not rate-limited (§6.5).

---

### 5.7 State coverage matrix

| Screen | loading | empty | error | populated | long content | permission denied |
|---|---|---|---|---|---|---|
| Gallery | SkeletonGrid | library / no-results / no-archived | inline + retry | ✓ | clamps + "+N" | public read / Curate hidden |
| Detail — preview | frame skeleton | empty render notice | timeout / blocked | ✓ | internal scroll | public read |
| Detail — source | code skeleton | no HTML | fetch retry | ✓ | show-all at 3k lines | public read |
| Detail — variables | 3 rows | VariablesEmpty | retry | ✓ | 480 px scroll | public read |
| Detail — versions | 5 rows | no versions | retry | ✓ | load older | public read |
| Snapshot | frame skeleton | empty render | timeout / not-found | ✓ | internal scroll | public read |
| Curate | direct-load skeleton | empty optional fields | field + form | ✓ | scroll body | hidden / 401 / 403 |
| Search + filters | palette skeleton | PaletteEmpty | search unavailable | ✓ | 1-line clamp | public read |
| System | stat + row skeletons | no events in range | per-section | ✓ | horizontal scroll | public read / admin for keys |
| 404 / 403 / 500 | n/a | n/a | ✓ | n/a | n/a | ✓ |

### Amendment log

- `SortSelect`, `AgentFilter`, and `PageSizeSelect` now bind to `sort`, `source_agent`, and `size`; `ResultCount`/`PaginationBar` derive from `page.number`, `page.total`, `page.size`, and `page.has_more`.
- Versions is cursor-paginated (`pagination.next_cursor`/`has_more`); preview renders sanitized `preview_html` via `srcdoc`, Source shows raw `html`, and export is a client-built Blob (no `/html` route).
- Error surfaces are keyed to §6.3 codes (`not_found`, `unauthenticated`, `forbidden`, `invalid_request`, `internal`, `service_unavailable`, `rate_limited`); the 409 name-conflict copy is removed because PATCH cannot produce it.

---

## 6. Wireframes

### 6.1 Gallery (desktop ≥1280, grid view)

```text
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ TopBar                                                                                    │
│ ┌───────────────┐  ┌──────────────────────────────────────────┐   ● Ingest healthy  (AK) │
│ │ ALON · Gallery│  │ 🔍 Search name, subject, or description  / │                        │
│ └───────────────┘  └──────────────────────────────────────────┘                        │
├──────────────────┬───────────────────────────────────────────────────────────────────────┤
│ CategoryRail     │ ContentRegion                                                          │
│                  │ GalleryHeader                                                          │
│ All templates 137│ Templates                                                              │
│ welcome       42 │ Every template your agents have published.                             │
│ onboarding    31 │                                                                        │
│ receipt       28 │ GalleryToolbar                                                         │
│ winback       19 │ ┌──────────────────────┐ SortSelect ▾   ViewToggle [▦][☰]             │
│ ─────────────    │ │ SearchInput          │                                                │
│ Archived       3 │ └──────────────────────┘                                                │
│                  │ FilterBar                                                              │
│                  │ StatusFilter [Active+Draft|Archived|All]  CategoryChip ×  AgentFilter  │
│                  │ ActiveFilterChips: [category: welcome ×] [tag: v2 ×]   ClearFilters      │
│                  │ ResultCount: 137 templates · page 1 of 6                               │
│                  │                                                                        │
│                  │ TemplateGrid (3 columns)                                               │
│                  │ ┌────────────┐ ┌────────────┐ ┌────────────┐                          │
│                  │ │ CardThumb  │ │ CardThumb  │ │ CardThumb  │                          │
│                  │ │ 16:10      │ │ fallback   │ │ 16:10      │                          │
│                  │ │ StatusBadge│ │ StatusBadge│ │ StatusBadge│                          │
│                  │ │ VersionPill│ │ VersionPill│ │ VersionPill│                          │
│                  │ ├────────────┤ ├────────────┤ ├────────────┤                          │
│                  │ │ CardTitle  │ │ CardTitle  │ │ CardTitle  │                          │
│                  │ │ CardDesc   │ │ CardDesc   │ │ CardDesc   │                          │
│                  │ │ TagRow     │ │ TagRow     │ │ TagRow     │                          │
│                  │ │ CardMeta   │ │ CardMeta   │ │ CardMeta   │                          │
│                  │ └────────────┘ └────────────┘ └────────────┘                          │
│                  │ ... 21 more cards                                                      │
│                  │ PaginationBar   ‹ Prev  1 2 3 … 6  Next ›        PageSizeSelect 24 ▾    │
│ System health    │                                                                        │
└──────────────────┴───────────────────────────────────────────────────────────────────────┘
                                                              ToastHost (bottom-right, overlay)
```

### 6.2 Detail — Preview tab (desktop ≥1280)

```text
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ TopBar  (identical to Gallery)                                                            │
├──────────────────────────────────────────────────────────────────────────────────────────┤
│ BreadcrumbBar:  Gallery / welcome / Welcome email                                         │
│                                                                                          │
│ DetailHeader                                                                             │
│ ┌────────────────────────────────────────────────────────────┐  ┌────────────────────┐  │
│ │ TitleBlock: Welcome email            [Active] [v4]          │  │ DetailActions      │  │
│ │ Subject: Welcome to ALON — let's get you set up             │  │ [Export ▾] [Edit]  │  │
│ └────────────────────────────────────────────────────────────┘  └────────────────────┘  │
│                                                                                          │
│ TabBar:  [ Preview ]  Source  Variables  Versions                                        │
├───────────────────────────────────────────────┬──────────────────────────────────────────┤
│ TabPanel                                      │ MetaPanel (sticky)                       │
│ PreviewToolbar                                │ Status        Active                     │
│ [Desktop|Mobile] [Light|Dark] [↻] [Open raw]  │ Category      welcome                    │
│ ┌───────────────────────────────────────────┐ │ Tags          welcome, v2, onboarding    │
│ │ PreviewFrame  (sandboxed iframe, 600 px)  │ │ Source agent  lifecycle-agent            │
│ │                                           │ │ Current ver   v4 · 2h ago                │
│ │   ┌───────────────────────────────────┐   │ │ Content hash  a1b2c3d4e5f6  ⧉            │
│ │   │  [rendered email content]         │   │ │ Created       2026-11-28 09:14           │
│ │   │                                   │   │ │ Updated       2026-12-03 00:02           │
│ │   │                                   │   │ │ Slug          welcome-email  ⧉           │
│ │   └───────────────────────────────────┘   │ │ Template ID   8f14…  ⧉                   │
│ └───────────────────────────────────────────┘ │                                          │
│                                               │ (collapses to accordion < 1024)          │
├───────────────────────────────────────────────┴──────────────────────────────────────────┤
│ StaleVersionBanner (only when a newer version exists): "v5 published 8s ago — Refresh"   │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

### 6.3 Curate modal (over Detail; desktop ≥1024)

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  (Detail page dimmed behind, 40% backdrop)                                   │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ CurateModal                                                     [ × ]  │  │
│  │ TitleBlock: Edit details                                               │  │
│  │ ────────────────────────────────────────────────────────────────────── │  │
│  │ CurateForm (scroll body)                                               │  │
│  │  NameField          [ Welcome email                              ] 17/120│
│  │  DescriptionField   [ The first email a new user receives…       ] 210/500│
│  │  CategorySelect     [ welcome ▾ ]                                      │  │
│  │  TagInput           [welcome ×] [v2 ×] [ + Add tag ]         Up to 10   │  │
│  │  StatusSelect       [ Draft | (Active) | Archived ]                    │  │
│  │  CurateNotice       ⓘ HTML, subject, and variables come from the        │  │
│  │                       publishing agent. Editing metadata never creates  │  │
│  │                       a new version.                                    │  │
│  │ ────────────────────────────────────────────────────────────────────── │  │
│  │ CurateFooter                                      [ Cancel ] [Save changes]│
│  └────────────────────────────────────────────────────────────────────────┘  │
│                                                                              │
│  UnsavedChangesDialog (nested, only when dirty + Esc/backdrop)               │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 7. Card & list anatomy

### 7.1 `TemplateCard` — what shows at a glance

| Region | Content | Rule |
|---|---|---|
| `CardThumb` | `thumbnail_url` rendered 16:10, `object-fit: cover`, top corners 8 px | Fixed box 100% × 160 px at 3-col; never determines card height. |
| `StatusBadge` | Overlaid top-left on thumb, 8 px inset | Always visible, including hover. |
| `VersionPill` | Top-right on thumb, "v4" | Tabular numerals; tooltip carries full timestamp and agent. |
| `CardTitle` | `name` | 2-line clamp, 16/24 semibold; full value in `title` and accessible name. |
| `CardDescription` | `description` | 2-line clamp, 14/22, secondary color; absent → render nothing (no "No description"). |
| `TagRow` | First 3 `tags` as chips + "+N" | Chips are non-interactive on the card (the card is a link); clicking a chip is not a separate action at card level. |
| `CardMeta` | `source_agent` · "updated {relative}" | Relative under 7 days, absolute after ("28 Nov 2026"); `<time datetime>`. |
| `CardMenu` | ⋯ icon button | Appears on hover/focus, always present in the tab order; opens Edit details, Copy HTML, Copy manifest, Archive/Restore, Copy link. |
| `QuickExportButton` | ↓ icon button | Hover/focus only, `aria-label="Export {name}"`; opens the same `ExportMenu` in card context. |

The **entire card** is one `<a>`; `CardMenu` and `QuickExportButton` are sibling buttons positioned over it, never nested inside the anchor.

### 7.2 Truncation rules

| Field | Limit | Method | Full value available via |
|---|---|---|---|
| `name` (card) | 2 lines (~64 chars) | CSS `-webkit-line-clamp: 2` | `title` attribute + accessible name + Detail h1 |
| `name` (detail h1) | 2 lines | clamp | Tooltip on the heading |
| `description` (card) | 2 lines (~120 chars) | clamp | Detail subhead / Curate |
| `description` (detail) | 3 lines + "Show more" | clamp + disclosure | Expanded inline |
| `tags` (card) | 3 chips + "+N" | count overflow | Detail meta panel lists all |
| `tags` (detail) | all, wraps | — | — |
| `source_agent` | 1 line, 20 chars, middle ellipsis | `…` | Tooltip full |
| `subject` | 2 lines | clamp | Tooltip + manifest |
| `content_hash` | 12 chars | suffix cut | Copy full via `MetaPanel` |
| `idempotency_key` (system) | 16 chars | middle ellipsis | Copy full |
| `request_id` (system) | 24 chars | middle ellipsis | Copy full |
| Category chip | 1 line, 18 chars | ellipsis | Tooltip |
| Slug | never truncated in meta | wraps at hyphens | Copy |

Numbers are never truncated: counts use full digits up to 9,999 then "12.4k".

### 7.3 Thumbnail strategy and fallback

1. `thumbnail_url` is rendered through `<img loading="lazy" decoding="async" width="480" height="300" srcset="…1x, …2x">`. First 8 cards use `loading="eager"` + `fetchpriority="high"` for the first 3.
2. While loading: a flat `bg.subtle` block with a 3 px `ProgressBar`; **no spinner** (spinners in grids are visual noise).
3. On `error` / null / 404: `CardMonogram` — category-initial glyph on a deterministic two-tone gradient derived from a hash of `slug`, plus the template's initial. No broken-image icon, no grey "image unavailable" text.
4. If the thumbnail is older than the current version (server flag or version mismatch in the URL), still show it but add a subtle "preview updated" shimmer once when the refresh lands. Never block the card on thumbnail freshness.
5. Thumbnails are never used as the sole identifier: the title is always text.

### 7.4 `StatusBadge` semantics

| Status | Fill / text | Dot | Label | Meaning in UI copy | Placement |
|---|---|---|---|---|---|
| `draft` | `bg.subtle` / `text.secondary` | hollow gray | "Draft" | "Agent published it; you haven't reviewed it yet." | Card thumb, Detail header, Curate |
| `active` | `success.subtle` / `success.default` | filled green | "Active" | "Approved and current." | Same |
| `archived` | `warning.subtle` / `warning.default` | filled amber | "Archived" | "Hidden from the default gallery; links still work." | Same + banner on Detail |

Status is never conveyed by color alone: the dot is paired with a text label, and the archived card also reduces thumbnail opacity to 0.7.

### 7.5 Version indicator

- `VersionPill` renders `v{version}` with tabular numerals, 12/16 medium, radius 999.
- Tooltip: "Version 4 · published 3 Dec 2026, 00:02 by lifecycle-agent".
- A 6 px accent dot precedes the pill when the current version is < 24 h old ("new" signal), with `aria-label="New version, published today"`.
- On a card, the pill shows the **current** version. Never show a version count ("4 versions") — it is not the same fact.
- In the Versions tab, the newest row carries a "Current" badge; older rows carry no badge.

### 7.6 List view (density alternative)

`ViewToggle` → List renders the same data as 56 px rows: thumb 64×40, name, category, status badge, version, agent, updated. Used above 1,000 results or by user preference. Same keyboard model, same menu. No table header in list view (it is not a data grid); column meaning is carried by alignment and the `aria-label` of each row link.

---

## 8. Design tokens

Token names are CSS custom properties in the form `--tg-{group}-{role}`. Light is the default; dark activates via `[data-theme="dark"]` and `prefers-color-scheme` when the user has not chosen.

### 8.1 Color

| Token | Light | Dark | Use |
|---|---|---|---|
| `--tg-bg-canvas` | `#F6F7F9` | `#0B0F15` | App background behind content |
| `--tg-bg-surface` | `#FFFFFF` | `#121821` | Cards, panels, modal |
| `--tg-bg-subtle` | `#EEF0F4` | `#1A2230` | Hover fills, badges, skeletons |
| `--tg-bg-raised` | `#FFFFFF` | `#18202B` | Popovers, menus (paired with elevation) |
| `--tg-bg-inverse` | `#101828` | `#E7EBF1` | Tooltip background |
| `--tg-text-primary` | `#101828` | `#E7EBF1` | Headings, body |
| `--tg-text-secondary` | `#475467` | `#A9B4C4` | Descriptions, meta |
| `--tg-text-tertiary` | `#5D6B7E` | `#8C99AB` | Captions, placeholders |
| `--tg-text-inverse` | `#FFFFFF` | `#0B0F15` | Text on inverse |
| `--tg-text-on-accent` | `#FFFFFF` | `#121821` | Primary button label |
| `--tg-border-subtle` | `#E3E7ED` | `#222C39` | Dividers, card outlines |
| `--tg-border-default` | `#D5DAE2` | `#2A3543` | Input rest state, table rules |
| `--tg-border-strong` | `#8A94A6` | `#6B7A90` | Input hover/active, focusable boundaries (≥ 3:1) |
| `--tg-accent-default` | `#1D4ED8` | `#8FB3FF` | Links, primary actions, selected |
| `--tg-accent-hover` | `#1E40AF` | `#B0C8FF` | Hover / pressed |
| `--tg-accent-subtle` | `#E8EEFE` | `#1B2A4A` | Selected rows, active nav, info tint |
| `--tg-success-default` | `#067647` | `#57D68A` | Active status, success text |
| `--tg-success-subtle` | `#E6F6EC` | `#12291D` | Active badge fill |
| `--tg-warning-default` | `#B54708` | `#F5B547` | Archived status, warnings |
| `--tg-warning-subtle` | `#FDF3E4` | `#2C2213` | Archived badge fill |
| `--tg-danger-default` | `#B42318` | `#FF8A7A` | Destructive, errors |
| `--tg-danger-subtle` | `#FDEBE9` | `#331715` | Error banner fill |
| `--tg-focus-ring` | `#2563EB` | `#8FB3FF` | 2 px focus outline, 2 px offset |
| `--tg-overlay-scrim` | `rgba(16,24,40,0.40)` | `rgba(0,0,0,0.60)` | Modal/search backdrop |
| `--tg-skeleton-base` | `#EEF0F4` | `#1A2230` | Skeleton block |
| `--tg-skeleton-sheen` | `#F7F8FA` | `#222C39` | Shimmer highlight |

### 8.2 Contrast audit (measured, not estimated)

WCAG 2.2 AA requires 4.5:1 for normal text, 3:1 for large text (≥ 24 px regular / 18.66 px bold) and for meaningful non-text UI boundaries.

| Pair | Light | Dark | Requirement | Verdict |
|---|---|---|---|---|
| `text-primary` on `bg-surface` | 17.75:1 | 14.90:1 | 4.5 | AAA |
| `text-primary` on `bg-canvas` | 16.56:1 | 16.05:1 | 4.5 | AAA |
| `text-secondary` on `bg-surface` | 7.69:1 | 8.50:1 | 4.5 | AAA |
| `text-tertiary` on `bg-surface` | 5.43:1 | 6.16:1 | 4.5 | AA |
| `text-tertiary` on `bg-subtle` | 4.76:1 | 5.52:1 | 4.5 | AA |
| `text-tertiary` on `bg-canvas` | 5.06:1 | 6.64:1 | 4.5 | AA |
| `accent-default` on `bg-surface` | 6.70:1 | 8.54:1 | 4.5 | AA |
| `accent-default` on `accent-subtle` | 5.77:1 | 6.81:1 | 4.5 | AA |
| `text-on-accent` on `accent-default` | 6.70:1 | 8.54:1 | 4.5 | AA |
| `text-on-accent` on `accent-hover` | 8.72:1 | 10.65:1 | 4.5 | AAA |
| `success-default` on `success-subtle` | 5.08:1 | 8.37:1 | 4.5 | AA |
| `warning-default` on `warning-subtle` | 4.94:1 | 8.61:1 | 4.5 | AA |
| `danger-default` on `danger-subtle` | 5.71:1 | 7.20:1 | 4.5 | AA |
| `text-inverse` on `danger-default` | 6.57:1 | 7.78:1 | 4.5 | AA |
| `border-strong` on `bg-surface` | 3.06:1 | 4.08:1 | 3.0 (UI boundary) | Pass |
| `focus-ring` on `bg-canvas` | 4.82:1 | 9.20:1 | 3.0 (focus indicator) | Pass |
| Neutral badge `#475467` on `bg-subtle` | 6.74:1 | 7.61:1 | 4.5 | AA |

Non-negotiable: no text token is used on a tinted background where the measured ratio is under 4.5:1. `border-subtle` and `border-default` are decorative and never the only indicator of an interactive boundary.

### 8.3 Typography

Font stack: `Inter var, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`. Mono: `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`. Base size 14 px (dense admin UI); `html { font-size: 100% }` so browser zoom and user font-size settings are honored. All sizes in `rem` in implementation.

| Token | Size / line-height | Weight | Tracking | Use |
|---|---|---|---|---|
| `display` | 32 / 40 (2rem / 2.5rem) | 600 | -0.02em | Error pages, empty-state headline |
| `h1` | 24 / 32 (1.5 / 2) | 600 | -0.01em | Detail title, page titles |
| `h2` | 20 / 28 (1.25 / 1.75) | 600 | -0.01em | Section headings |
| `h3` | 16 / 24 (1 / 1.5) | 600 | 0 | Card titles, modal titles |
| `body-lg` | 15 / 24 | 400 | 0 | Detail description, empty-state body |
| `body` | 14 / 22 (0.875 / 1.375) | 400 | 0 | Default UI text |
| `body-strong` | 14 / 22 | 600 | 0 | Labels, table headers |
| `small` | 13 / 20 | 400 | 0 | Meta, helper text |
| `caption` | 12 / 16 | 500 | 0.01em | Badges, pills, counts |
| `overline` | 11 / 16 | 600 | 0.06em, uppercase | Error code, section eyebrows |
| `code` | 13 / 20 | 400 | 0 | Source, hashes, tokens |
| `code-sm` | 12 / 18 | 400 | 0 | Inline tokens, request IDs |

Rules: body copy never below 13 px; 12 px only for non-essential labels that are duplicated in an accessible name; max line length 72ch for descriptions; numerals in counts, versions, and sizes use `font-variant-numeric: tabular-nums`.

### 8.4 Spacing

4 px base. Tokens: `--tg-space-0: 0`, `-1: 2px`, `-2: 4px`, `-3: 8px`, `-4: 12px`, `-5: 16px`, `-6: 24px`, `-7: 32px`, `-8: 40px`, `-9: 48px`, `-10: 64px`, `-11: 80px`.

| Context | Value |
|---|---|
| Icon-to-label gap | 8 px (`-3`) |
| Button padding (md) | 10 px 16 px |
| Input padding | 8 px 12 px |
| Card internal padding | 16 px |
| Grid gap | 24 px desktop, 16 px < 768 |
| Section rhythm | 32 px between major blocks |
| Page gutters | 32 px ≥1280, 24 px 768–1279, 16 px < 768 |
| Meta panel row gap | 12 px |

### 8.5 Radius

`--tg-radius-xs: 4px` (badges, small chips) · `--tg-radius-sm: 6px` (buttons, inputs) · `--tg-radius-md: 8px` (inner thumbnail, popovers) · `--tg-radius-lg: 12px` (cards, modals) · `--tg-radius-pill: 999px` (status pills, version pills, filter chips) · `--tg-radius-circle: 50%` (icon buttons, avatar).

### 8.6 Elevation

| Token | Value (light) | Dark adjustment |
|---|---|---|
| `--tg-shadow-0` | `none` | `none` |
| `--tg-shadow-1` | `0 1px 2px rgba(16,24,40,0.06)` | `0 1px 2px rgba(0,0,0,0.50)` |
| `--tg-shadow-2` | `0 4px 12px rgba(16,24,40,0.10)` | `0 4px 12px rgba(0,0,0,0.55)` |
| `--tg-shadow-3` | `0 12px 32px rgba(16,24,40,0.16)` | `0 12px 32px rgba(0,0,0,0.65)` |
| `--tg-shadow-focus` | `0 0 0 3px rgba(37,99,235,0.35)` | `0 0 0 3px rgba(143,179,255,0.45)` |

Cards rest at `shadow-1` and lift to `shadow-2` on hover (no transform scale — it blurs text). Popovers/menus use `shadow-2`; modals and palette use `shadow-3`.

### 8.7 Motion

| Token | Value | Use |
|---|---|---|
| `--tg-duration-0` | `0ms` | Reduced motion, state swaps |
| `--tg-duration-1` | `120ms` | Hover, focus, chip removal |
| `--tg-duration-2` | `180ms` | Popover, dropdown, toast enter |
| `--tg-duration-3` | `240ms` | Modal, palette, drawer |
| `--tg-duration-4` | `320ms` | Toast exit only |
| `--tg-ease-standard` | `cubic-bezier(0.2, 0, 0, 1)` | Enter + move |
| `--tg-ease-enter` | `cubic-bezier(0, 0, 0.2, 1)` | Appearing surfaces |
| `--tg-ease-exit` | `cubic-bezier(0.4, 0, 1, 1)` | Dismissing surfaces |

Rules: animate `opacity` and `transform` only; never animate layout properties. Skeletons shimmer at 1.4 s linear; under `prefers-reduced-motion: reduce` all durations collapse to `0ms` and the shimmer becomes a static fill.

### 8.8 Z-index and layering

`base 0` → `sticky-header 10` → `rail 20` → `dropdown 30` → `overlay 40` → `modal 50` → `toast 60` → `tooltip 70`. No component invents a z-index outside this scale.

### 8.9 Iconography

24 px grid, 1.75 px stroke, round caps (Lucide-compatible). Sizes: 16 px inline with 13–14 px text, 20 px in buttons, 24 px in empty states. Icons that carry meaning always have a text label or `aria-label`; decorative icons are `aria-hidden="true"`. Status uses a dot + label, never an icon alone.

---

## 9. Accessibility

Target: **WCAG 2.2 Level AA**, verified per release. The audit below is a build contract, not an aspiration.

### 9.1 Commitments

1. Every interactive element is reachable and operable by keyboard, in a logical order, with a visible focus indicator.
2. No information is conveyed by color alone (status = dot + label; errors = icon + text; required = label + badge).
3. Text meets 4.5:1; large text and UI boundaries meet 3:1 (§8.2).
4. The page reflows at 320 px width and 400% zoom without two-dimensional scrolling, except the source code block and the system table, which are explicitly scrollable regions with `role="region"` and an accessible name.
5. All async outcomes are announced: result counts (polite), toasts (polite), errors (assertive), modal open/close (focus movement).
6. Motion is optional; no animation runs when `prefers-reduced-motion: reduce` is set.

### 9.2 Focus order per screen

**Gallery:** skip link → `BrandLockup` → `GlobalSearchTrigger` → `SystemStatusDot` → `AccountMenu` → `CategoryRail` items → `SearchInput` → `SortSelect` → `ViewToggle` → `StatusFilter` → `CategoryChip`s → `TagFilter` → `AgentFilter` → active `Chip` remove buttons → `ClearFiltersButton` → cards in reading order (one tab stop each; arrow keys move within the grid) → `PaginationBar` → `PageSizeSelect` → footer.

**Detail:** skip link → chrome → `BreadcrumbBar` links → `StatusBadge` (not focusable; skipped) → `VersionPill` → `ExportMenu` → `Edit details` → overflow actions → `TabBar` (single tab stop, arrow keys switch tabs per WAI-ARIA tabs pattern) → active panel content in DOM order (preview toolbar → iframe → nothing else, or source controls → code region, etc.) → `MetaPanel` copy buttons → `HistoricalVersionBanner` action when present.

**Curate:** dialog container → `NameField` → `DescriptionField` → `CategorySelect` → `TagInput` (tokens' remove buttons in order) → `StatusSelect` → `Cancel` → `Save changes`. Focus is trapped; `Esc` closes unless guarded. On close, focus returns to the invoking `CurateButton`.

**Search palette:** `PaletteInput` → results in visual order → footer hint (non-focusable text). `Esc` returns focus to `GlobalSearchTrigger`.

**System:** chrome → `StatCard` buttons → service rows (non-interactive) → time range → result filter → pause toggle → table rows (roving) → rejected-row expand buttons → pagination.

**Error pages:** primary action first, secondary second; chrome remains reachable.

### 9.3 Focus-visible treatment

- `:focus-visible` → `outline: 2px solid var(--tg-focus-ring); outline-offset: 2px; border-radius` inherited.
- On dark surfaces the ring is `#8FB3FF` (9.2:1 vs canvas).
- The ring is never removed for mouse users via `outline: none` without a replacement; `:focus:not(:focus-visible)` may only suppress the ring when a pointer initiated the interaction, and components must still expose a hover state.
- Cards: the ring wraps the whole card at 2 px offset 2 px; the `CardMenu` button gets its own ring when focused.
- Inputs: focus = `border-color: accent` + `box-shadow: shadow-focus`, so the indicator is visible against adjacent white.

### 9.4 Preview iframe

- Accessible name: `title="Preview of Welcome email, version 4"` — updated whenever `name` or version changes. `aria-describedby` points to a visually hidden sentence: "Sandboxed email preview. Scripts are disabled. Use the Source tab for the raw HTML."
- The iframe is keyboard-focusable (`tabindex="0"`) so keyboard users can scroll the rendered email with arrow keys/Page Down. A focus ring is drawn on the **container** (not inside the cross-origin document) via `:focus-within`.
- The email HTML must not contain focusable elements that trap focus: `sandbox` without `allow-scripts` prevents script-driven focus capture; any `<a>` inside is inert for navigation because clicks are intercepted with a tooltip "Links are disabled in preview."
- The Source tab is the guaranteed accessible equivalent: every piece of information visible in the preview is available as text. Document this pairing in the preview's description.
- No auto-playing motion inside the preview is possible (no scripts); CSS animations inside the email are allowed but the frame is not auto-focused, so they do not steal attention.

### 9.5 Live regions

| Event | Region | Politeness | Copy example |
|---|---|---|---|
| Result count after search/filter/page | `#tg-result-status` (visually hidden, `role="status"`) | polite, debounced 400 ms | "24 templates, page 1 of 6" |
| Filter chip removed | same region | polite | "Tag v2 removed. 31 templates." |
| Toast (copy, save, archive) | `ToastHost`, each toast `role="status"` | polite | "HTML copied — v4, 18.2 KB" |
| Form validation error | `FormError` `role="alert"` | assertive | "Name is required." |
| Page-level error | `ErrorState` heading `role="alert"` on mount | assertive | "We couldn't load the gallery." |
| Ingest refresh on `/system` | `#tg-live-status` | polite, only when count changes | "2 new ingest events" |
| Preview failure | inside `PreviewFallback`, `role="alert"` | assertive | "Preview didn't finish rendering." |

Toasts never contain the only copy of critical information: the same state is reflected in the UI (badge, banner, list). Auto-dismiss is 6 s for success, manual-dismiss only for errors.

### 9.6 Reduced motion

`@media (prefers-reduced-motion: reduce)`: all transitions and animations `0.01ms`; skeleton shimmer replaced by static `bg-subtle`; `LiveIndicator` stops pulsing and relies on text; toast slides replaced by fade-in-place; no smooth scrolling (`scroll-behavior: auto`); modal/palette open with no scale transform. The app must remain fully understandable with motion disabled.

### 9.7 Target sizes and pointer behavior

- Minimum hit target 24×24 CSS px (WCAG 2.5.8); default icon buttons are 32×32 with 8 px visual glyph; touch contexts (≤ 1024 px) use 44×44.
- Adjacent targets have ≥ 8 px spacing; card menu and quick export are separated by 8 px and never overlap the card link's activation zone by more than 0 (they sit above it with their own hit area).
- No action requires dragging (2.5.7). `TagInput` supports keyboard-only add/remove; no drag-to-reorder anywhere.
- `PaginationBar` page numbers are 32×32 minimum, with 8 px gaps.

### 9.8 Other WCAG 2.2 criteria worth naming

- **2.4.11 Focus Not Obscured:** sticky `TopBar` is 56 px; `scroll-padding-top: 72px` on the scroll container so focused cards/tabs are never hidden beneath it.
- **3.3.7 Redundant Entry:** Curate preserves all previously typed values across validation failures and refetches; no field is cleared on error.
- **3.3.8 Accessible Authentication:** no cognitive test in the UI; sign-in is delegated to the auth layer (Architecture §10.6 — email/password, argon2id, secure cookie) and must not require transcription of a code without paste support.
- **1.4.13 Content on Hover or Focus:** tooltips are dismissible with `Esc`, hoverable, and persistent while hovered; no tooltip contains interactive content.
- **2.5.4 Motion Actuation:** no device-motion or gesture-only actions.

### 9.9 Verification checklist (per release)

1. Tab through every screen; every stop has a visible ring and a sensible order.
2. Screen-reader pass (VoiceOver + NVDA) on Gallery → Detail → Curate → Export toast.
3. 400% zoom at 1280 px: no clipped controls; source and system table scroll within named regions.
4. Forced-colors mode: borders and focus rings remain visible (use `currentColor` and `BorderColor`, not background-only state).
5. `prefers-reduced-motion` pass: zero motion, all state changes still legible.
6. Contrast spot-check of the table in §8.2 against the shipped CSS variables.

---

## 10. Microcopy

Voice: direct, specific, never cute. Name the object, name the version, name the next action. No exclamation marks. Errors say what happened, why it matters, and what to do next — without blaming the user.

| Location | Copy | Notes |
|---|---|---|
| App name | ALON · Template Gallery | `BrandLockup`, links to `/` |
| Search placeholder | Search name, subject, or description | Matches brief's search scope exactly |
| Palette placeholder | Jump to a template, category, or page… | Overlay input |
| Result count | 137 templates · page 1 of 6 | `page.total` · page `page.number` of `ceil(total/size)`; singular: "1 template · page 1 of 1" |
| Empty library heading | No templates yet | Only when zero templates exist |
| Empty library body | When an agent publishes its first template, it appears here. Publishing is one POST to `/api/v1/templates`. | Names the mechanism; no false "Get started" button |
| Empty library primary | Copy ingest example | Copies a working `curl` |
| Empty library secondary | Check system health | → `/system` |
| Empty library toast | Ingest example copied | Includes API key placeholder `$TG_API_KEY`, never a real key |
| No search results heading | No templates match “welcome v3” | Query echoed verbatim, quoted |
| No search results body | Search covers name, subject, and description. Try a shorter phrase, or clear a filter. | Sets expectations honestly |
| No search results actions | Clear search · Clear filters | Two distinct actions |
| No archived heading | Nothing archived yet | Only when `status=archived` and `page.total = 0` |
| All-archived hint | 0 active templates. 3 archived. | Inline above grid, links to `status=archived` |
| Gallery error heading | We couldn't load the gallery | Not "Oops" |
| Gallery error body | The server didn't respond. Your search and filters are still here. | Preserves trust in state |
| Gallery error action | Try again | Retry same URL |
| Retry exhausted | Still not loading. Reference `req_01H…` when reporting this. | Request id in `<details>` |
| Card menu | Edit details · Copy HTML · Copy manifest · Copy link · Archive | Archive becomes Restore for archived |
| Archive dialog title | Archive “Welcome email”? | Names the object |
| Archive dialog body | It will disappear from the default gallery. Links keep working, and you can restore it from Show archived. | Explains reversibility |
| Archive confirm | Archive template | Destructive style |
| Archive cancel | Keep active | Explicit, not "Cancel" |
| Archive toast | “Welcome email” archived | Undo for 5 s |
| Restore toast | “Welcome email” restored to Active | Undo for 5 s |
| Detail export button | Export | Split button, caret opens menu |
| Export menu — download | Download HTML | On snapshot: "Download v3 HTML" |
| Export menu — copy | Copy HTML | Copies exact stored bytes |
| Export menu — manifest | Copy manifest | JSON, `manifest.v1` |
| Export menu — preview | Preview manifest | Opens `ManifestPreviewDialog` |
| Copy HTML toast | HTML copied — v4, 18.2 KB | Version + size, always |
| Copy manifest toast | Manifest copied — JSON, 412 B | Size included |
| Clipboard denied toast | Couldn't access the clipboard. The HTML is selected — press ⌘C to copy. | Platform-aware key |
| Download toast | Downloaded welcome-email-v4.html (18.2 KB) | Predictable filename |
| Download error toast | Download failed. Reference `req_01H…` and try again. | Never loses the version context |
| Detail subject label | Subject: | Prefix in `TitleBlock` |
| Meta labels | Status · Category · Tags · Source agent · Current version · Content hash · Created · Updated · Slug · Template ID | Verbatim `source_agent` intent |
| Hash copy tooltip | Copy full content hash | Shows 12-char short form |
| Hash copied toast | Content hash copied | — |
| Slug copied toast | Slug copied | — |
| Preview loading | Rendering preview… | Inside the frame area |
| Preview timeout heading | Preview didn't finish rendering | Cause-specific, not generic |
| Preview timeout body | The HTML may reference images or fonts that no longer load. The source is unchanged. | Distinguishes render failure from data loss |
| Preview timeout action | Open Source | Primary escape hatch |
| Preview blocked heading | Preview blocked for safety | Sandbox/CSP case |
| Preview blocked body | This template tried to load scripts or remote content. Scripts are stripped before rendering. | Explains the security model |
| Preview empty | This version renders no visible content. | With "Open Source" |
| Historical banner | Viewing v3, published 28 Nov 2026. This is not the current version. | + "Back to latest" |
| Stale version banner | v5 was published 8s ago. | + "Refresh" — never auto-swaps |
| Variables empty heading | No variables declared | Absence is information |
| Variables empty body | This version doesn't declare merge variables. Any personalization tokens in the HTML are hard-coded. | Prevents false confidence |
| Required variable badge | required | On `VariablesTable` row |
| Missing example | — | With warning icon + tooltip "No example value provided" |
| Versions empty | No versions recorded | + "This indicates a data problem — check system health." |
| Version delta | +1 variable · 1 changed | Tooltip lists names |
| Curate title | Edit details | — |
| Curate notice | HTML, subject, and variables come from the publishing agent. Editing metadata never creates a new version. | The product boundary, in the UI |
| Name error | Name is required. | Assertive, focus field |
| Name too long | Name must be 120 characters or fewer. | Counter shows the overflow |
| Tag limit | Use up to 10 tags. | At the 11th attempt |
| Duplicate tag | “welcome” is already added. | Case-insensitive dedupe |
| Save button | Save changes | Disabled only when pristine: tooltip "No changes yet" |
| Save success toast | Changes saved | Includes name when renamed: "Renamed to “Welcome email v2”" |
| Save error | Couldn't save. Your edits are still here. | Values preserved, Retry |
| Validation error | Couldn't save: {message from `error.details`}. | Field-level, 400 `invalid_request` |
| Unsaved dialog title | Discard your changes? | — |
| Unsaved dialog body | You have unsaved edits to this template. | — |
| Unsaved keep | Keep editing | Primary |
| Unsaved discard | Discard | Destructive |
| System title | System health | — |
| Stat labels | Templates · Versions · Publishes (24h) · Rejected (24h) | — |
| Live indicator | Live · updated 12s ago | Paused: "Paused · updated 2m ago" |
| Ingest empty | No ingest events in this range | + "Widen to 7 days" |
| Ingest result — accepted | Accepted | Green |
| Ingest result — duplicate | Duplicate — no new version | Neutral gray; body "Identical `content_hash`; the previous version was kept." |
| Ingest result — rejected | Rejected | Red; accordion shows code + request id |
| Ingest rejected detail | `invalid_request`: variable “first_name” is missing `example`. Request `req_01H…` | Real code from §6.3, copyable id |
| Ingest success banner | v4 published by lifecycle-agent · 12s ago | On Detail after a new version lands |
| 404 title | That template doesn't exist | — |
| 404 body | The slug may be mistyped, or the template was never published. | Attempted path shown in `<code>` |
| 404 actions | Search templates · Go to gallery | — |
| 403 title | You're signed in as a viewer | Authenticated session without the admin role (`forbidden`) |
| 403 body | Viewing and exporting are available. Editing needs the admin account. | No dead end |
| 403 action | Back to gallery | A missing session is `unauthenticated` (401) and goes to sign-in instead |
| 500 title | Something broke on our side | — |
| 500 body | Nothing you did caused this. Reference `req_01H…` when reporting it. | Request id in details |
| 500 actions | Try again · Go to gallery | — |
| Offline banner | You're offline. Showing the last loaded page. | `role="status"` |
| Shortcut sheet title | Keyboard shortcuts | Grouped: Global, Gallery, Detail, Curate |
| Filter drawer button | Filters (2) | Count of non-default filters |
| Show archived toggle | Show archived | On `StatusFilter` / empty-state hint |

---

## 11. Responsive behavior

Breakpoints (min-width, mobile-last): `sm 480`, `md 768`, `lg 1024`, `xl 1280`, `2xl 1536`. Layout is fluid between breakpoints; no fixed-width page.

| Breakpoint | Gallery | Detail | Curate | System |
|---|---|---|---|---|
| **< 480** (min supported 360) | 1-column cards; `CategoryRail` hidden; `Filters (n)` button opens `FilterDrawer`; `TopBar` search collapses to icon + palette; `PaginationBar` compact (Prev/Next + "Page 1 of 6") | Header stacks; `TabBar` horizontally scrollable with edge fade; preview scales to container width (~340 px); `MetaPanel` becomes an accordion below content; `DetailActions` collapse to `Export` + `⋯` | **Desktop-only** — `Edit details` hidden; direct URL shows 403-style notice "Editing needs a screen 1024 px or wider." | Cards instead of table; stat cards 2×2; time range full width |
| **480–767** | 2-column cards; search still icon-only | Same as above, preview ~440 px | Desktop-only | Stat cards 2×2; event rows as cards |
| **768–1023** | 2-column cards; `CategoryRail` collapsed to `RailToggle` (overlay); `FilterBar` shows status + chips, tags/agent in `FilterDrawer` | Two-column header; tabs full width; preview 600 px scaled to fit; meta panel below content | Desktop-only (gate at 1024) | Table with horizontal scroll; sticky first column |
| **1024–1279** | 3-column cards; `CategoryRail` visible (200 px); full `FilterBar` | Content + 320 px `MetaPanel` side by side; preview scaled to pane | Modal 560 px, fully usable | Full table; 4 stat cards in a row |
| **1280–1535** | 3-column cards; rail 240 px | Same; preview at native 600 px with room to spare | Modal + backdrop | Table with all columns |
| **≥ 1536** | 4-column cards; content max-width 1440 px centered | Content max 1100 px + meta 320 px | Modal | Table, roomier columns |

**Minimum supported width: 360 px.** Below 360 px the app remains functional but is untested; no horizontal page scroll is allowed at 360 px except inside the source code block and the system table.

**Explicitly desktop-only (Phase 1):** Curate form (`/t/{slug}/edit`), manifest preview dialog at card level, the ingest event table's full column set (a card fallback is provided below 1024 px), side-by-side preview+source snapshot layout (stacked below 1280 px, source accessible via tab), and drag interactions — none exist.

**Touch behavior:** hover-only affordances (`CardMenu`, `QuickExportButton`) are always visible below 1024 px and on any `(hover: none)` device. 44×44 targets in touch contexts. `FilterDrawer` uses an "Apply" footer because immediate-apply on touch causes layout thrash behind the drawer.

**Zoom/reflow:** at 400% zoom on a 1280 px viewport (effective 320 px), the layout follows the < 480 column: single-column cards, stacked Detail, no loss of function except Curate (which shows the desktop-only notice). Text never clips; controls wrap rather than overflow.

**Typography scaling:** sizes are rem-based; user font-size increases up to 200% must not break card heights (cards grow, grids reflow). Line clamps are a maximum, not a fixed height.

---

## 12. Performance perception

### 12.1 Budgets

| Metric | Target (p75) | Rationale |
|---|---|---|
| First contentful paint (app chrome) | < 800 ms | Chrome must feel instant even when data is slow |
| Gallery grid interactive | < 1.5 s | 24 cards + thumbnails |
| Search response (keystroke → results) | < 300 ms p95 server, 250 ms debounce | Feels like filtering, not querying |
| Detail preview rendered | < 1.5 s p75 | The trust moment cannot feel slow |
| Tab switch (client-side) | < 100 ms | Content already fetched where possible |
| Export download start | < 500 ms | Small HTML files |

### 12.2 Skeletons vs spinners

| Surface | Treatment | Why |
|---|---|---|
| Gallery initial load | `SkeletonGrid`, card-shaped, exact geometry | Preserves layout and communicates "content is coming", not "app is thinking" |
| Gallery refetch (search/filter/page) | Keep old results at 60% opacity + 2 px `ProgressBar` under toolbar | Skeleton flash on every keystroke is worse than slightly stale content |
| Pagination | Keep current page visible until the next resolves; scroll to top only after render | Prevents a blank page between pages |
| Detail header | Rendered from list cache instantly | Name/status/version are known before the body arrives |
| Detail preview | Skeleton frame + centered `Spinner` + "Rendering preview…" | The iframe is the only true unknown; a spinner inside a frame reads as rendering, not loading-app |
| Source tab | 24-line code skeleton | Maintains the code block's shape |
| Variables tab | 3 row skeletons | Cheap, avoids a spinner flash |
| Versions tab | 5 row skeletons | — |
| System table | 8 row skeletons + stat skeletons | — |
| Curate | No spinner on open (data present); `Spinner` in Save button while saving | — |
| Search palette | 3 result skeletons after 150 ms | Only show if the fetch exceeds a beat |
| Toasts | No loading state; action already resolved | — |

Full-page spinners are banned. A spinner is always scoped to the region it blocks, and never replaces chrome.

### 12.3 Optimistic updates

| Action | Optimistic? | Rollback | Notes |
|---|---|---|---|
| Status change via Curate save | Yes — badge/segmented control update immediately | Restore previous status + form error | Failure keeps the form open with values |
| Name/description/tag/category save | Yes — header and card update immediately | Restore previous values, reopen form with edits | Only after client validation passes |
| Archive from card/detail | Yes — card animates out, detail shows archived banner | Undo toast for 5 s calls restore | Server archive is committed before the toast appears |
| Restore | Yes | Undo returns to archived | Safe direction |
| Export/copy | No | n/a | Must reflect real bytes; fake success is unacceptable |
| Search/filter | No (stale-while-revalidate) | n/a | Never show results for a query that hasn't returned |
| Version publish (agent) | Never optimistic | n/a | Only an `IngestEvent` proves it |

### 12.4 Thumbnail and asset loading

- Fixed `width`/`height` attributes plus CSS `aspect-ratio: 16 / 10` — zero layout shift while images load.
- `loading="lazy"` for all but the first 8 cards; first 3 use `fetchpriority="high"`.
- `srcset` at 1× and 2×; `sizes` matches the grid column width per breakpoint.
- Blur-up: a 24 px wide inline LQIP (or the monogram gradient) paints immediately, then the full image fades in over 120 ms (0 ms under reduced motion).
- On `error`, swap to `CardMonogram` permanently for the session; do not retry a broken URL in a loop (max 1 retry after 3 s).
- Detail preview images inside the iframe are controlled by the email HTML; the app does not rewrite them. The preview's 4 s timeout covers missing remote assets.

### 12.5 Interaction latency masking

- Card hover/focus ≥150 ms triggers route-chunk and detail-payload prefetch; opening feels instantaneous.
- Tab panels keep previously fetched tab data in memory for the session (`staleTime` 60 s), so returning to Preview does not re-render the iframe.
- The preview iframe is mounted lazily on first Preview activation and then kept alive (hidden, not unmounted) when switching tabs.
- Search requests are abortable; stale responses are discarded by request sequence number, never by timing.
- All mutations are single-flight per template; the Save button disables during the request to prevent duplicate PATCHes.

---

## Open Questions

**Section 13 of 13.** Each item is addressed to the Orchestrator; Architect input is requested where noted. Items answered by `Architecture/00-System-Architecture.md` have been removed (architecture existence, pagination style, auth model, slug immutability, search scope, thumbnail failures, HTML size cap, `source_agent` vocabulary). Recommended defaults are what UX will build against if no answer arrives.

1. **Multi-status default filter.** The default gallery filter is Active + Draft (archived hidden) because a first publish lands as `draft` (Architecture §15.4) and hiding drafts would make a successful publish invisible. The ratified list contract documents `status` as a single exact match (§6.7) and does not mark it repeatable, so `?status=active&status=draft` is not yet guaranteed to OR-combine. **Recommended alternative:** accept repeated `status` and OR-combine it like `source_agent`. Until ratified, UX sends `status=active` only and exposes Draft as an explicit chip; the archived count stays visible.
2. **Empty-category filter.** The breadcrumb's "Uncategorized" segment needs a value, but `category` is an exact match and the API has no empty-category predicate. **Recommended default:** reserve `category=__none` server-side (maps to `category = ''`). Until then the crumb is plain text, not a link (§3.3).
3. **Read surfaces with no endpoint.** The UI needs facet counts (category/tag/status/`source_agent`) for the rail, chips, and filter counts, the distinct `source_agent` list for `AgentFilter`, and the `/system` ingest ledger plus 24 h stats. Architecture §6.1 exposes only `/health` and `/health/live` for system data. **Recommended default:** additive v1 endpoints — `GET /api/v1/templates/facets?<same filters>` returning counts per facet, and `GET /api/v1/ingest-events` + `GET /api/v1/stats` (admin session); additive under §6.6. Until then the rail/chips show no counts and `/system` renders health only.
4. **Manifest schema.** Architecture §6 does not define a manifest. **Recommended default:** keep `manifest.v1` = `{ schema, slug, name, version, subject, preheader, variables[], content_hash, source_agent, exported_at }`, documented next to the API schema and versioned independently.
5. **Preview theme toggle semantics.** Email HTML is authored for its own colors; inverting it would misrepresent the artifact. **Recommended default:** the toggle themes only the surrounding chrome, while the iframe always renders the email as authored. Confirm this is acceptable, or drop the toggle from Phase 1.
6. **Undo window for archive/restore.** **Recommended default:** 5 seconds, client-side, with the server write already committed and Undo issuing the inverse `PATCH`. A true transactional undo would be an Architect decision.
7. **Curate being desktop-only.** The form is the only write path and the brief targets desktop daily use. **Recommended default:** gate at 1024 px for Phase 1, with a clear notice on smaller screens; revisit after real usage data.
8. **Activity/audit visibility for humans.** Architecture §5.1 defines an `audit_log` for curation and key rotation, but §6.1 exposes no read endpoint for it. **Recommended default:** System health shows ingest events only; Curate changes are recorded server-side but not surfaced in the UI in Phase 1.
