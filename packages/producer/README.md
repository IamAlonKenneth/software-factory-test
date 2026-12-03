# @template-gallery/producer

Publish an email template to Template Gallery in **one call**, without knowing
the HTTP details. Built for AI agents (and the humans who write them).

- **Deterministic idempotency** — the `Idempotency-Key` is `sha256(html + "\n" + subject)`,
  the server's own `content_hash` input (spec §7.3/§13.4, ADR 0004 D4). Re-running
  the identical publish returns the stored result (`replayed: true`, same version);
  an intentional edit produces a new version. A dropped response can never become a
  duplicate version.
- **Retries that are safe by construction** — 3 attempts, 250 ms → 1 s → 4 s with
  jitter, only on network errors, `429` and `5xx`; `Retry-After` is honoured; `4xx`
  is never retried.
- **Typed errors** — `GalleryError` with `code`, `status`, `requestId`, `message`
  and an actionable `fix` hint (`401` → check `GALLERY_API_KEY`, `413` → html over
  512 KB, `409` → slug conflict).
- **Zero runtime dependencies** — `node:` builtins only; argument parsing is by hand.
- **Secrets stay out of logs** — the API key is redacted from every message,
  including errors echoed back by the API.

## Install

```bash
pnpm add @template-gallery/producer
# or run the CLI without installing:
npx @template-gallery/producer publish --help
```

## Quickstart (10 lines)

```ts
import { publishTemplate } from '@template-gallery/producer';

await publishTemplate({
  slug: 'welcome-email',              // stable forever; a new version = new content, same slug
  name: 'Welcome Email',
  html: '<!doctype html><html><body><h1>Welcome {{firstName}}</h1></body></html>',
  sourceAgent: 'lifecycle-bot',
  tags: ['onboarding'],
});
// → { templateId, slug, version: 1, url, replayed: false, contentHash, thumbnailUrl: null }
```

```bash
export GALLERY_API_URL="https://gallery.example.com/api/v1"
export GALLERY_API_KEY="tg_…"          # ask the gallery operator for a templates:write key

template-gallery publish --file out.html --slug welcome-email --agent lifecycle-bot
```

## API

### `publishTemplate(input, options?)`

| `input` | type | required | notes |
|---|---|---|---|
| `slug` | `string` | ✓ | `^[a-z0-9][a-z0-9-]{0,63}[a-z0-9]$`; the stable identity across versions |
| `name` | `string` | ✓ | 1–200 chars |
| `html` | `string` | ✓ | ≤ 512 KB **bytes**; the body is stored and preview-sanitised server-side |
| `sourceAgent` | `string` | ✓ | the producing agent's identity |
| `subject` | `string` | | defaults to the HTML `<title>`, then `name`; ≤ 200 chars |
| `preheader` | `string` | | ≤ 200 chars |
| `description` | `string` | | ≤ 2000 chars |
| `category` | `string` | | ≤ 64 chars |
| `tags` | `string[]` | | ≤ 20 tags, ≤ 40 chars each |
| `variables` | `{ name, required, example? }[]` | | ≤ 50; names `[A-Za-z_][A-Za-z0-9_]*` |
| `status` | `'draft' \| 'active'` | | validated, **not sent** — see note below |

| `options` | default | meaning |
|---|---|---|
| `baseUrl` | `GALLERY_API_URL` → `TEMPLATE_GALLERY_URL` | a bare origin gets `/api/v1` appended |
| `apiKey` | `GALLERY_API_KEY` → `TEMPLATE_GALLERY_API_KEY` | never logged |
| `timeoutMs` | `10000` | per attempt |
| `retries` | `3` | total attempts |
| `idempotencyKey` | derived (D4) | override only if you know why |
| `dryRun` | `false` | return the exact request; send nothing; needs no key |
| `betweenMs` | `150` | delay between `publishMany` items |
| `fetchImpl`, `sleep`, `random`, `env` | — | advanced/testing seams |

Returns `Promise<PublishResult>`:

```ts
{ templateId: string; slug: string; version: number; url: string;
  replayed: boolean; contentHash: string; thumbnailUrl: string | null }
```

With `{ dryRun: true }` it returns a `PublishPlan` instead:

```ts
{ dryRun: true; method: 'POST'; url: string; idempotencyKey: string;
  headers: Record<string, string>; body: PublishRequestBody }
```

### `publishMany(inputs, options?)`

Publishes **sequentially** (never unbounded concurrency against one API), one item
at a time with `betweenMs` between them. Returns one `PromiseSettledResult` per
input; a failure does not abort the batch.

```ts
const results = await publishMany([welcome, receipt, reset]);
for (const result of results) {
  if (result.status === 'fulfilled') console.log(result.value.slug, result.value.version);
  else console.error((result.reason as GalleryError).code);
}
```

### Errors

```ts
import { GalleryError } from '@template-gallery/producer';

try {
  await publishTemplate(input);
} catch (error) {
  if (error instanceof GalleryError) {
    console.error(error.code, error.status, error.requestId, error.message, error.fix);
  }
}
```

`code` is one of `missing_config`, `validation_error`, `network_error`, `timeout`,
`invalid_response`, or a server code (`unauthenticated`, `conflict`,
`payload_too_large`, `rate_limited`, …). `fix` is a one-line remedy for the common
cases. `error.toJSON()` is safe to log.

### Also exported

`planPublish(input, options)` (dry run), `deriveIdempotencyKey({ html, subject })`,
`contentHash(html, subject)`, `newIdempotencyKey()`, `validateInput(input)`,
`extractTitle(html)`, `resolveBaseUrl` / `resolveApiKey`, all types.

## CLI

```
template-gallery publish --file <path|-> --slug <slug> --agent <name> [options]
```

| Flag | Meaning |
|---|---|
| `--file <path>` / `-` | HTML source; `-` reads stdin (required) |
| `--slug <slug>` | stable slug (required) |
| `--agent <name>` | producing agent identity (required) |
| `--name <name>` | display name; default derived from the slug (`welcome-email` → `Welcome Email`) |
| `--subject <text>` | subject; default: the file's `<title>`, then `--name` |
| `--preheader`, `--description`, `--category` | as in the API |
| `--tag <tag>` | repeatable; each occurrence adds one tag |
| `--status draft\|active` | validated; v1 publish always creates a draft |
| `--url <baseUrl>` | API base URL (else `GALLERY_API_URL` / `TEMPLATE_GALLERY_URL`) |
| `--api-key <key>` | prefer the env var; a flag leaks into shell history |
| `--new-idempotency` | operator-forced republish: fresh random key, new version |
| `--timeout-ms`, `--retries` | transport tuning |
| `--dry-run` | print the exact JSON body and the idempotency key; send nothing |
| `--json` | print exactly one JSON object on stdout (for agents) |
| `-h/--help`, `-V/--version` | help / version |

Exit codes: **0** published or replayed · **1** refused by the API (or the network
failed) · **2** usage/validation error (bad flags, unreadable file, missing config).

```console
$ template-gallery publish --file out.html --slug welcome-email --agent lifecycle-bot --dry-run --json
{"dryRun":true,"method":"POST","url":"http://127.0.0.1:3000/api/v1/templates","idempotencyKey":"…","headers":{"x-api-key":"[redacted]"},"body":{…}}

$ template-gallery publish --file out.html --slug welcome-email --agent lifecycle-bot
published welcome-email v1
  http://127.0.0.1:3000/templates/welcome-email

$ template-gallery publish --file out.html --slug welcome-email --agent lifecycle-bot
replayed welcome-email v1 — unchanged content, no new version
```

## Notes and limits

- **`status` is validated but not sent.** `POST /api/v1/templates` has a closed
  schema and v1 always creates `draft` (§7.2 step 6, §15); the gallery's curate
  action activates it. Passing `--status active` prints a one-line note.
- **`sourceAgent` is not sent either** — the server derives `source_agent` from the
  API key. Keep them consistent.
- `--new-idempotency` intentionally breaks the "same content ⇒ same version"
  guarantee; it exists so an operator can force a version bump.
- The key is derived from **content only** (html + subject), so publishing
  byte-identical content under a *different* slug replays the first publish and
  returns that slug. Give distinct templates a distinct subject (or pass
  `--new-idempotency`); this is the price of a retry-safe deterministic key (D4).
- Thumbnails are rendered asynchronously by the worker; `thumbnailUrl` is `null`
  at first and the gallery fills it in later (§9.3).
- 512 KB is measured in **UTF-8 bytes** on both sides.

## Tests

```bash
pnpm --filter @template-gallery/producer test    # unit, stub fetch
pnpm --filter @template-gallery/producer build
```

The integration test is skipped unless an API is running:

```bash
GALLERY_TEST_URL=http://127.0.0.1:3000/api/v1 \
GALLERY_TEST_API_KEY=tg_… \
pnpm --filter @template-gallery/producer test
```

It publishes a real template, republishes the identical bytes (asserting
`replayed === true` and an unchanged version), then edits the HTML and asserts a
new version — against `POST /api/v1/templates`, not a stub.
