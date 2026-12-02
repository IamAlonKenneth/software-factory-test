# TASK — CODER: producer SDK + CLI (the point of the whole product)

## Role
CODER. This is the seam the project exists for: an agent that writes email templates must be able to
publish one in a single call, safely, without knowing our HTTP details.

## Read first
- `docs/specs/00-System-Architecture.md` §13 (integration contract) and the new §13.4 (SDK surface,
  as amended by ARCHITECT)
- `docs/decisions/0004-phase3.md` D4 (deterministic idempotency)
- `api/src/routes/templates.ts` — the real `POST /api/v1/templates` body and response

## Deliverable — `packages/producer/`
```
packages/producer/
  package.json          name @template-gallery/producer, bin { "template-gallery": "dist/cli.js" }
  tsconfig.json
  src/index.ts          publishTemplate(), publishMany(), errors
  src/client.ts         HTTP client: retries, timeout, auth, response parsing
  src/idempotency.ts    deterministic key derivation
  src/cli.ts            the `template-gallery` command
  test/*.test.ts
README.md               in the package: install, 10-line quickstart, API reference
docs/INTEGRATION.md     in the repo root: how an agent author wires this in
```

### API
```ts
publishTemplate(input: {
  slug: string; name: string; html: string; subject?: string; preheader?: string;
  description?: string; category?: string; tags?: string[]; status?: 'draft'|'active';
  variables?: { name: string; required: boolean; example?: string }[];
  sourceAgent: string;
}, options?: {
  baseUrl?: string; apiKey?: string; timeoutMs?: number; retries?: number;
  idempotencyKey?: string; dryRun?: boolean;
}): Promise<{ templateId: string; slug: string; version: number; url: string;
              replayed: boolean; contentHash: string; thumbnailUrl: string | null }>
```
- `publishMany(inputs, options)` → `PromiseSettledResult` per input, publishing sequentially with
  a small delay (never unbounded concurrency against one API).
- Config resolution order: explicit option → env (`GALLERY_API_URL`, `GALLERY_API_KEY`) → error with
  a message that names the missing variable. Never log the key; redact it in every error path.
- `Idempotency-Key` = `sha256(subject + "\n" + html)` hex (D4) unless overridden. Same content twice
  ⇒ second call returns `replayed: true` and the same version.
- Retries: 3 attempts total, backoff 250 ms / 1 s / 4 s with jitter, only on network errors, `429`,
  and `5xx`. Never retry `4xx`. Honour `Retry-After` when present.
- Errors: a typed `GalleryError` with `code`, `status`, `requestId`, `message`, and a `fix` hint for
  the common ones (`401` → "check GALLERY_API_KEY", `413` → "html exceeds 512 KB",
  `409` → "slug conflict: another agent published different content for this slug").

### CLI
```
template-gallery publish --file out.html --slug welcome-email --name "Welcome Email" \
  --agent lifecycle-bot [--subject "..."] [--preheader "..."] [--category onboarding] \
  [--tag a --tag b] [--status draft|active] [--url http://...] [--dry-run] [--json]
```
- Reads `html` from `--file` (`-` for stdin), derives `name` from `--name` or the slug,
  `subject` from `--subject` or the file's `<title>`.
- `--dry-run` prints the exact JSON body and the idempotency key, sends nothing.
- `--json` prints a single JSON object on stdout (for agents); default prints a human line.
- Exit codes: `0` published or replayed, `1` refused by the API, `2` usage/validation error.

## Testing
Unit tests with a stub fetch covering: happy path; replay (`replayed: true`); retry on 503 then
success (assert 2 attempts and the same idempotency key both times); no retry on 400; 401 produces the
`fix` hint; key never appears in any error message or log; `--dry-run` sends nothing; CLI arg parsing
incl. repeated `--tag` and stdin.
Plus one **integration test guarded by `GALLERY_TEST_URL`** that publishes a real template to a
running API, republishes it, and asserts `version` stayed the same and `replayed` is true. Skip
cleanly (with a visible `skipped` message) when the env var is absent.

## Constraints
- Zero runtime dependencies outside `node:` builtins (arg parsing by hand). Dev deps may include
  typescript/vitest only.
- Do not `git push`. Do not modify `api/**` or `web/**`.
- The package must build with `pnpm --filter @template-gallery/producer build`.

## Definition of done
- `pnpm --filter @template-gallery/producer test` and `build` green; paste the tails.
- Paste a real CLI transcript: `--dry-run`, then a live publish, then the same publish again showing
  `replayed`.
- Reply with: the public API surface, CLI flags, test count, and what the integration test needs.
