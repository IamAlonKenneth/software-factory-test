/**
 * Typed error surface for the producer SDK.
 *
 * Every failure the SDK can produce is a `GalleryError`, so an agent author can
 * branch on `code`/`status` without parsing prose. `fix` is a short, actionable
 * hint for the common failures (§13.4 / card P3-C).
 *
 * Secrets: the SDK never puts the API key in a message. `client.ts` scrubs every
 * outbound message anyway, and `GalleryError.toJSON()` is safe to log.
 */

export type GalleryErrorCode =
  | 'missing_config'
  | 'validation_error'
  | 'network_error'
  | 'timeout'
  | 'invalid_response'
  // Server-side codes from api/src/errors.ts (§6.3).
  | 'invalid_request'
  | 'missing_idempotency_key'
  | 'unauthenticated'
  | 'invalid_api_key'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'rate_limited'
  | 'server_error';

export interface GalleryErrorInit {
  code: GalleryErrorCode;
  message: string;
  /** HTTP status, or null for transport/config/validation failures. */
  status?: number | null;
  /** `x-request-id` / envelope `request_id`, when the API returned one. */
  requestId?: string | null;
  /** Short, actionable remedy. */
  fix?: string | null;
  /** Underlying cause, kept for debugging (never rendered by default). */
  cause?: unknown;
}

export class GalleryError extends Error {
  readonly code: GalleryErrorCode;
  readonly status: number | null;
  readonly requestId: string | null;
  readonly fix: string | null;

  constructor(init: GalleryErrorInit) {
    super(init.message);
    this.name = 'GalleryError';
    this.code = init.code;
    this.status = init.status ?? null;
    this.requestId = init.requestId ?? null;
    this.fix = init.fix ?? null;
    if (init.cause !== undefined) {
      Object.defineProperty(this, 'cause', {
        value: init.cause,
        enumerable: false,
        writable: true,
        configurable: true,
      });
    }
  }

  /** Safe to serialize into logs / `--json` output. Contains no credentials. */
  toJSON(): {
    code: GalleryErrorCode;
    status: number | null;
    requestId: string | null;
    message: string;
    fix: string | null;
  } {
    return {
      code: this.code,
      status: this.status,
      requestId: this.requestId,
      message: this.message,
      fix: this.fix,
    };
  }
}

/** A usage problem: bad flags, missing `--file`, unreadable file, bad input. */
export class UsageError extends GalleryError {
  constructor(message: string, fix?: string) {
    super({ code: 'validation_error', message, status: null, fix: fix ?? null });
    this.name = 'UsageError';
  }
}

const FIXES: Record<string, string> = {
  unauthenticated:
    'check GALLERY_API_KEY (or TEMPLATE_GALLERY_API_KEY): the key is missing, unknown, or revoked',
  invalid_api_key: 'check GALLERY_API_KEY (or TEMPLATE_GALLERY_API_KEY): the key has been revoked',
  forbidden: 'this API key lacks the templates:write scope — ask the gallery operator for a writer key',
  conflict:
    'slug conflict: another agent published different content for this slug — use a new slug or publish the same content',
  payload_too_large: 'html exceeds 512 KB (524288 bytes) — shrink the template or host images instead of inlining them',
  unsupported_media_type: 'the API only accepts application/json; this is an SDK bug, please report it',
  invalid_request: 'the API rejected the payload — see `message` for the offending field',
  missing_idempotency_key: 'the API rejected the derived Idempotency-Key — this is an SDK bug, please report it',
  rate_limited: 'rate limited (60 requests/minute) — wait and retry; the SDK already honours Retry-After',
  not_found: 'the API route was not found — check GALLERY_API_URL points at the API root (…/api/v1)',
  network_error: 'check GALLERY_API_URL is reachable and the gallery API is running',
  timeout: 'the API did not answer in time — raise timeoutMs or check API latency',
  invalid_response: 'the API returned a body this SDK does not understand — check the API version',
  missing_config: 'set GALLERY_API_URL and GALLERY_API_KEY (or TEMPLATE_GALLERY_URL / TEMPLATE_GALLERY_API_KEY)',
};

export function fixForCode(code: string): string | null {
  return FIXES[code] ?? null;
}

/**
 * Server codes that are not in the §6.3 list yet still map to a stable
 * client-side code, so callers never see `undefined`.
 */
export function codeFromStatus(status: number): GalleryErrorCode {
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 413) return 'payload_too_large';
  if (status === 415) return 'unsupported_media_type';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server_error';
  if (status >= 400) return 'invalid_request';
  return 'invalid_response';
}
