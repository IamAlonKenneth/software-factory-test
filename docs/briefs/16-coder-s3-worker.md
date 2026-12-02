# TASK — CODER: Phase 3 hardening B — S3 driver + thumbnail worker

## Role
CODER. Two production-only code paths that are currently stubs. Neither can be fully exercised on
this host (no S3, no Chromium), so the design requirement is **testability through injection** —
the logic must be provable with fakes, and the real adapters must be thin.

## Read first
- `docs/decisions/0004-phase3.md` (D3 worker-only thumbnails)
- `docs/specs/00-System-Architecture.md` §9 as amended by ARCHITECT (bucket layout, worker steps,
  failure path)
- `api/src/storage/index.ts` (the `StorageDriver` interface and the `S3Storage` stub)

## Part 1 — real S3 driver
Keep the interface exactly as it is (`put/get/delete/publicUrl/health`, `kind`). Implement
`S3Storage` with `@aws-sdk/client-s3`:
- constructor takes `{ region, bucket, endpoint?, accessKeyId, secretAccessKey, forcePathStyle }`
  from config (`S3_*` env vars, documented in `.env.example`)
- `put` streams the buffer with the correct `ContentType`; `get` returns `Buffer | null` (map
  `NoSuchKey` to `null`, do not throw); `delete` is idempotent; `health` does a `HeadBucket`
- `publicUrl(key)` → `${CDN_BASE_URL}/${key}` when set, otherwise the endpoint URL
- selected by `STORAGE_DRIVER=s3`; `fs` stays the default and unchanged
- **Tests:** inject a fake S3 client (the AWS SDK client is constructed behind a small seam so a
  fake object with `send()` can be substituted). Cover: put sends correct key/content-type; get maps
  `NoSuchKey` → `null`; delete idempotent; health false on a thrown error. No network in tests.

## Part 2 — thumbnail worker
The `thumbnail_job` outbox table already exists in the schema. Implement the worker as a separate
entrypoint (`api/src/worker.ts`) run by `node dist/worker.js`:
- loop: claim one job with `FOR UPDATE SKIP LOCKED`, set `started_at`, process, delete on success
- render: `Renderer` interface with `render(html): Promise<Buffer>`; the real implementation loads
  headless Chromium (Playwright) **lazily and only when `THUMBNAILS=on`** — importing Playwright
  must not happen when it is off (a test asserts the module is untouched)
- viewport 1200×900, deviceScaleFactor 1, screenshot WebP, block all network requests in the page
  context (§8.3: the renderer must not fetch anything), 15 s timeout
- store via the storage driver at `templates/<template_id>/versions/<version>/thumbnail.webp`,
  update `template_version.thumbnail_url`, then delete the job row
- failure: 3 attempts with backoff, then set `thumbnail_state = 'failed'` on the version and remove
  the job; the template stays published throughout (D3 invariant)
- graceful shutdown on SIGTERM (finish the current job, then exit)
- **Tests:** with a `fakeRenderer` — job claimed once under two concurrent workers (SKIP LOCKED),
  storage write happens, DB row updated, job deleted; renderer throws → retries then `failed`;
  `THUMBNAILS=off` → worker does not start and the API still publishes.

## Also
- `scripts/dev.sh` must not start the worker when `THUMBNAILS=off`.
- `.env.example`: document `S3_*`, `THUMBNAILS`, `CDN_BASE_URL`, `WORKER_POLL_MS`.
- A one-paragraph note in `docs/INTEGRATION.md` (create if absent) on what an operator must provide
  for thumbnails (the worker image has Chromium; the API image does not).

## Constraints
- Do not `git push`. Do not change the `fs` driver's behaviour. Do not make Playwright a dependency
  of the API image — the import must be dynamic and optional.
- The `StorageDriver` interface is frozen; if you need more, tell me instead of changing it.

## Definition of done
- `pnpm test`, `pnpm build` — paste both. New tests must cover the tables above with fakes.
- Reply with: driver + worker files, test count, what is provable locally vs what needs the deploy
  image, and the exact env vars added.
