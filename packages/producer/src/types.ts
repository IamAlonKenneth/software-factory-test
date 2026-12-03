/**
 * Public types for `@template-gallery/producer`.
 *
 * Field names follow the Phase 1 brief / §13.1 payload schema; the camelCase
 * names are the SDK's, mapped 1:1 onto the API's snake_case wire format.
 */

export type TemplateStatus = 'draft' | 'active';

export interface TemplateVariable {
  name: string;
  required: boolean;
  example?: unknown;
}

/** What an agent author supplies. Only `slug`, `name`, `html`, `sourceAgent` are mandatory. */
export interface TemplateInput {
  /** Stable identity across versions (§13.3 rule 2). */
  slug: string;
  name: string;
  html: string;
  /** Defaults to the HTML `<title>`, then to `name`. */
  subject?: string;
  preheader?: string;
  description?: string;
  category?: string;
  tags?: string[];
  /**
   * Accepted for forward compatibility. v1's publish endpoint has a closed
   * schema and always creates `draft` (§7.2 step 6, §15), so this value is
   * validated but not sent in the request body — see README.
   */
  status?: TemplateStatus;
  variables?: TemplateVariable[];
  /** Identity of the producing agent; the API also derives it from the API key. */
  sourceAgent: string;
}

export interface PublishOptions {
  /** Defaults to `GALLERY_API_URL`, then `TEMPLATE_GALLERY_URL`. */
  baseUrl?: string;
  /** Defaults to `GALLERY_API_KEY`, then `TEMPLATE_GALLERY_API_KEY`. */
  apiKey?: string;
  /** Per-attempt timeout. Default 10 000 ms. */
  timeoutMs?: number;
  /** Total attempts, not retries beyond the first. Default 3. */
  retries?: number;
  /** Overrides the D4 content-hash key. Change this only if you know why. */
  idempotencyKey?: string;
  /** Build and return the request without sending it. Never needs an API key. */
  dryRun?: boolean;
  /** Delay between sequential `publishMany` inputs. Default 150 ms. */
  betweenMs?: number;
  /** Maximum wait honoured from `Retry-After`/backoff. Default 60 000 ms. */
  maxRetryDelayMs?: number;

  // ---- Advanced / testing seams (no runtime dependency, no network) --------
  /** Replacement fetch, e.g. a stub in tests. Defaults to global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Replacement sleep, so retry tests run instantly. */
  sleep?: (ms: number) => Promise<void>;
  /** Jitter source in [0,1). Defaults to `Math.random`. */
  random?: () => number;
  /** Environment source. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
}

/** Exact JSON body sent to `POST /api/v1/templates`. */
export interface PublishRequestBody {
  slug: string;
  name: string;
  description?: string;
  category?: string;
  tags?: string[];
  subject: string;
  preheader?: string;
  html: string;
  variables?: TemplateVariable[];
}

export interface PublishResult {
  templateId: string;
  slug: string;
  version: number;
  url: string;
  /** True when the server returned the stored result for this key (§7.3). */
  replayed: boolean;
  contentHash: string;
  thumbnailUrl: string | null;
}

/** What `--dry-run` returns: the exact request that *would* be sent. */
export interface PublishPlan {
  dryRun: true;
  method: 'POST';
  url: string;
  idempotencyKey: string;
  /** Header values are redacted: the API key is never printed. */
  headers: Record<string, string>;
  body: PublishRequestBody;
}
