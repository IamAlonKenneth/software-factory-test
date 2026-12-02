# Phase 1 Brief — Template Gallery

**Project:** first-test-project
**Repo:** `~/software-factory/projects/first-test-project` (GitHub: `IamAlonKenneth/software-factory-test`)
**Vault:** `~/software-factory/vault` (Obsidian)
**Owner:** Alon (Synapse)
**Orchestrator:** orchestrator profile

---

## 1. Problem

Email templates are produced by separate AI agents (copy, design, lifecycle). Today they are
individual files/JSON blobs with no single place to review, compare, or retrieve them. Alon needs
one website that shows every template an agent has produced, and a clean seam so a new agent can
publish templates without touching the website's code.

## 2. Product in one sentence

A read-first template gallery: agents **publish** templates through a versioned API, humans
**browse, search, preview, and export** them in a web UI.

## 3. Who uses it

| Actor | Needs | Frequency |
|---|---|---|
| Alon (operator/creator) | See what agents produced, verify rendering, copy/export, approve or archive | Daily |
| Template-producing agent | Push a new template or a new version, idempotently, with no human step | Per generation run |
| Future collaborator | Browse a read-only library, no publish rights | Occasional |

Assumption: single-tenant, single admin account in v1. Multi-user RBAC is explicitly out of scope
but the data model must not block it (every row carries `owner_id` / `tenant_id`).

## 4. Canonical objects (shared contract — both agents must use these exact names)

```
EmailTemplate            // logical template, one row per logical name
  id            uuid
  slug          text, unique, url-safe
  name          text
  description   text
  category      text            // e.g. welcome, onboarding, receipt, winback
  tags          text[]
  status        enum(draft, active, archived)
  current_version_id  uuid
  source_agent  text            // which agent produced it
  created_at / updated_at

TemplateVersion          // immutable snapshot, one row per publish
  id            uuid
  template_id   uuid
  version       int             // monotonically increasing per template
  subject       text
  preheader     text
  html          text            // full HTML document
  plain_text    text, nullable
  variables     jsonb           // declared merge vars: [{name, required, example}]
  thumbnail_url text, nullable  // rendered preview image
  content_hash  text            // sha256 of html+subject, used for idempotency
  created_at

IngestEvent              // audit trail of writes from agents
  id, template_id, version_id, source_agent, idempotency_key, received_at, payload_bytes
```

## 5. Core user flows (v1)

1. **Ingest** — agent `POST`s a template payload with an idempotency key and API key; server
   upserts logical template by `slug`, appends a new immutable version, refreshes thumbnail,
   returns `{template_id, version, url}`. Replaying the same key returns the same result.
2. **Browse** — gallery grid, newest first, with category chips, tag filter, search on
   name/subject/description, pagination (cursor or page+limit).
3. **Inspect** — template detail: sandboxed rendered preview, metadata panel, version history,
   raw HTML source tab, declared variables table.
4. **Export** — download `.html`, copy HTML to clipboard, copy a JSON manifest.
5. **Curate** — change status (active/archived), edit name/description/tags/category. No HTML
   editing in v1 (the generating agent owns HTML).

## 6. Hard requirements

- **Scalable ingestion:** stateless app instances, no in-memory state, DB + object storage only.
- **Pluggable integration:** versioned REST API (`/api/v1/...`), API-key auth per agent, plus a
  documented JSON schema and one worked `curl` example. Webhook/event emission is optional, must
  be designed for but not required in v1.
- **Safe preview:** untrusted agent HTML must never execute in the app origin. Sandboxed iframe
  with `sandbox` attribute, no script execution, CSP enforced.
- **Idempotent publishes:** `content_hash` + `idempotency_key` prevent duplicate versions.
- **Assets:** thumbnails and inline images in object storage, never in the DB or the repo.

## 7. Non-goals for v1

Sending email, campaign scheduling, a WYSIWYG template editor, multi-tenant billing, mobile app.

## 8. Phase 1 deliverables

| Owner | Deliverable | Path |
|---|---|---|
| ARCHITECT | System architecture spec: stack, components, data model DDL, API contract, ingestion flow, security model, scaling path, open questions | `Architecture/00-System-Architecture.md` |
| UX | UI/UX spec: IA, screen-by-screen flows, component inventory, states (empty/loading/error), responsive rules, design tokens | `UX-Specs/00-UX-Flow.md` |

Both agents write markdown into the vault. **No application code in Phase 1.**
Both must end with an `## Open Questions` section addressed to the Orchestrator.
