# Integration notes

## Producer SDK & CLI — publishing from an agent (O1)

An agent that writes email templates should never hand-write an HTTP request or an
idempotency key. Use `@template-gallery/producer` (source: `packages/producer/`):

```bash
pnpm add @template-gallery/producer        # or: npx @template-gallery/producer publish …
export GALLERY_API_URL="https://gallery.example.com/api/v1"
export GALLERY_API_KEY="tg_…"              # templates:write key, from the gallery operator

template-gallery publish --file out.html --slug welcome-email --agent lifecycle-bot \
  --subject "Welcome to {{product}}!" --category welcome --tag onboarding
```

Programmatic equivalent — one call, no HTTP details:

```ts
import { publishTemplate } from '@template-gallery/producer';

const result = await publishTemplate({
  slug: 'welcome-email',                 // stable across versions (§13.3 rule 2)
  name: 'Welcome Email',
  html,                                   // ≤ 512 KB of UTF-8
  sourceAgent: 'lifecycle-bot',
  subject: 'Welcome to {{product}}!',     // optional: falls back to <title>, then name
  variables: [{ name: 'product', required: true, example: 'Acme' }],
});
// result: { templateId, slug, version, url, replayed, contentHash, thumbnailUrl }
```

`url` is the template's public web page, `${WEB_BASE_URL}/t/<slug>` — set
`WEB_BASE_URL` on the API to the gallery origin. `thumbnailUrl` is a stored asset
under `PUBLIC_BASE_URL` (the `/media` route); the two are deliberately different
origins in development and may share one in production.

How it stays safe on a flaky network:

- The SDK derives `Idempotency-Key = sha256(html + "\n" + subject)` — the server's
  own `content_hash` input (§7.3, ADR 0004 D4). Re-running the same publish returns
  the stored result with `replayed: true` and the **same** version; an edited
  template produces a new version. No random key, so a dropped response can never
  duplicate a version.
- Retries: 3 attempts, 250 ms → 1 s → 4 s with jitter, only on network errors,
  `429` and `5xx`; `Retry-After` is honoured; `4xx` is never retried.
- `--dry-run` prints the exact JSON body and the derived key and sends nothing;
  `--json` prints one JSON object for agent consumption. Exit codes: `0` published
  or replayed, `1` refused by the API, `2` usage/validation error.
- Errors are `GalleryError` with `code`, `status`, `requestId`, `message` and a
  `fix` hint (`401` → check `GALLERY_API_KEY`, `413` → html over 512 KB,
  `409` → slug conflict). The API key is redacted from every message.
- `--new-idempotency` forces a new version of unchanged content (operator-only).

Agent authors: validate locally first (`validateInput`) so a bad template fails
before a network round-trip. `publishMany` publishes sequentially with a small
delay, never unbounded concurrency. `status` is accepted but **not sent** in v1 —
`POST /api/v1/templates` always creates `draft` (§7.2 step 6); activate via curation.

Integration test (skipped unless an API is running):

```bash
GALLERY_TEST_URL=http://127.0.0.1:3000/api/v1 GALLERY_TEST_API_KEY=tg_… \
  pnpm --filter @template-gallery/producer test
```

Full reference: `packages/producer/README.md`.

## Thumbnails (worker image, not the API image)

Thumbnail rendering is worker-only by design (spec §9.3, ADR 0004 D3): the API
never launches a browser and publishes successfully with `thumbnail_url = null`.
To turn thumbnails on, an operator must run the dedicated worker image
(`deploy/Dockerfile.worker`, built from the same source tree with Playwright's
Chromium) as a separate process, and make sure it shares the API's database and
storage backend. The worker claims `thumbnail_job` rows with
`FOR UPDATE SKIP LOCKED`, renders `preview_html` in headless Chromium at
1200×900 with scripts disabled and every network request blocked, stores WebP at
`templates/<template_id>/versions/<version>/thumbnail.webp`, updates
`template_version.thumbnail_url` (and `email_template.thumbnail_state`), then
deletes the job row. Set `THUMBNAILS=on` in the worker's environment (and in the
API's, so it enqueues outbox rows at publish time); set `WORKER_POLL_MS` to tune
the poll interval, and `CDN_BASE_URL` so the stored URLs point at the public CDN
rather than the S3 endpoint. (With the `fs` driver the URL is
`PUBLIC_BASE_URL/<key>`, so whatever serves that origin must expose the storage
directory; object storage is the intended production backend.) The API image
deliberately does not contain
Chromium or Playwright — do not add them there. If you only run the API, leave
`THUMBNAILS=off`; the gallery degrades to the monogram placeholder.
