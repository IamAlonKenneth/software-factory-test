import {
  GalleryError,
  UsageError,
  codeFromStatus,
  fixForCode,
  type GalleryErrorCode,
} from './errors.js';
import { deriveIdempotencyKey } from './idempotency.js';
import type {
  PublishOptions,
  PublishPlan,
  PublishRequestBody,
  PublishResult,
  TemplateInput,
} from './types.js';

// §13 caps. html is capped by *bytes* on the wire, so a multi-byte character
// near the limit must not slip past a `.length` check.
const MAX_HTML_BYTES = 524288;
const MAX_SUBJECT_CHARS = 200;
const MAX_PREHEADER_CHARS = 200;
const MAX_DESCRIPTION_CHARS = 2000;
const MAX_CATEGORY_CHARS = 64;
const MAX_TAGS = 20;
const MAX_TAG_CHARS = 40;
const MAX_VARIABLES = 50;
const MAX_VARIABLE_NAME_CHARS = 64;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}[a-z0-9]$/;
const VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_ATTEMPTS = 3;
const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;
/** 3 attempts => 2 waits. Values from §13.4 / D4. */
const BACKOFF_MS = [250, 1000, 4000] as const;
const DEFAULT_BASE_URL = 'https://gallery.example.com/api/v1';

export interface ResolvedTransport {
  baseUrl: string;
  apiKey: string | null;
  timeoutMs: number;
  attempts: number;
  maxRetryDelayMs: number;
  fetchImpl: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Resolve the base URL: explicit option → env → error naming the variable.
 * A bare origin (`http://localhost:3000`) gets `/api/v1` appended so operators
 * can paste the URL they use for the web app.
 */
export function resolveBaseUrl(
  options: PublishOptions = {},
  env: Record<string, string | undefined> = process.env,
): string {
  const raw = options.baseUrl ?? env.GALLERY_API_URL ?? env.TEMPLATE_GALLERY_URL;
  if (!raw || raw.trim() === '') {
    throw new GalleryError({
      code: 'missing_config',
      message:
        'No API base URL: pass baseUrl (or --url) or set GALLERY_API_URL (alias: TEMPLATE_GALLERY_URL).',
      fix: 'e.g. export GALLERY_API_URL="http://127.0.0.1:3000/api/v1"',
    });
  }
  return normalizeBaseUrl(raw);
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new GalleryError({ code: 'missing_config', message: 'The API base URL is empty.' });
  }
  return /\/api\/v1$/.test(trimmed) ? trimmed : `${trimmed}/api/v1`;
}

/** Resolve the API key: explicit option → env → error naming the variable. */
export function resolveApiKey(
  options: PublishOptions = {},
  env: Record<string, string | undefined> = process.env,
): string {
  const raw = options.apiKey ?? env.GALLERY_API_KEY ?? env.TEMPLATE_GALLERY_API_KEY;
  if (!raw || raw.trim() === '') {
    throw new GalleryError({
      code: 'missing_config',
      message:
        'No API key: pass apiKey (or --api-key) or set GALLERY_API_KEY (alias: TEMPLATE_GALLERY_API_KEY).',
      fix: 'export GALLERY_API_KEY="tg_…" — ask the gallery operator for a templates:write key',
    });
  }
  return raw.trim();
}

export function resolveTransport(
  options: PublishOptions = {},
  env: Record<string, string | undefined> = process.env,
  opts: { requireApiKey?: boolean; allowDefaultBaseUrl?: boolean } = {},
): ResolvedTransport {
  let baseUrl: string;
  try {
    baseUrl = resolveBaseUrl(options, env);
  } catch (error) {
    if (!opts.allowDefaultBaseUrl) throw error;
    baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
  }
  const apiKey = opts.requireApiKey === false ? null : resolveApiKey(options, env);
  return {
    baseUrl,
    apiKey,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    attempts: Math.max(1, options.retries ?? DEFAULT_ATTEMPTS),
    maxRetryDelayMs: options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS,
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    sleep: options.sleep ?? defaultSleep,
    random: options.random ?? Math.random,
  };
}

/**
 * Remove credentials from any string that could reach a human or a log. Both
 * the exact key and any `tg_…` shaped token are redacted.
 */
export function makeScrubber(apiKey: string | null): (value: string) => string {
  return (value: string): string => {
    let out = value;
    if (apiKey && apiKey.length > 0) out = out.split(apiKey).join('[redacted]');
    return out.replace(/tg_[A-Za-z0-9_-]{16,}/g, '[redacted]');
  };
}

/** Collapse `<title>` whitespace and decode the handful of entities HTML allows. */
export function extractTitle(html: string): string | null {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!match || match[1] === undefined) return null;
  const decoded = match[1]
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return decoded === '' ? null : decoded;
}

/** subject → `<title>` → name (§13.4 CLI surface). */
export function resolveSubject(input: TemplateInput): string {
  const explicit = input.subject?.trim();
  if (explicit) return explicit;
  const title = extractTitle(input.html);
  if (title) return title;
  return input.name;
}

function invalid(message: string, fix?: string): never {
  throw new GalleryError({ code: 'validation_error', message, fix: fix ?? null });
}

/**
 * Payload-limit failures are not usage errors: the contract is that a refused
 * request exits 1, exactly as it would if the API answered 413. This keeps the
 * CLI's exit code identical whether the cap is caught locally or server-side.
 */
function tooLarge(message: string, fix?: string): never {
  throw new GalleryError({
    code: 'payload_too_large',
    status: null,
    message,
    fix: fix ?? fixForCode('payload_too_large'),
  });
}

/**
 * Validate one input against the server's schema and the §13.3 caps *before*
 * a request is made, so a bad template fails fast with an actionable message
 * instead of a 400 round-trip.
 */
export function validateInput(input: TemplateInput): PublishRequestBody {
  if (typeof input !== 'object' || input === null) invalid('Template input must be an object.');
  if (typeof input.slug !== 'string' || !SLUG_PATTERN.test(input.slug)) {
    invalid(
      `Invalid slug ${JSON.stringify(input.slug)}: use lowercase letters, digits and single hyphens, 2–65 chars.`,
      'e.g. --slug welcome-email',
    );
  }
  if (typeof input.name !== 'string' || input.name.trim() === '' || input.name.length > 200) {
    invalid('Invalid name: 1–200 characters are required.', 'e.g. --name "Welcome Email"');
  }
  if (typeof input.html !== 'string' || input.html.length === 0) {
    invalid('Invalid html: it must be a non-empty string.', 'e.g. --file out.html');
  }
  const htmlBytes = Buffer.byteLength(input.html, 'utf8');
  if (htmlBytes > MAX_HTML_BYTES) {
    tooLarge(
      `html is ${htmlBytes} bytes; the limit is 512 KB (${MAX_HTML_BYTES} bytes).`,
      'html exceeds 512 KB — shrink the template, or host images and link them instead of inlining them',
    );
  }
  const subject = resolveSubject(input);
  if (subject.length === 0 || subject.length > MAX_SUBJECT_CHARS) {
    invalid(`Invalid subject: 1–${MAX_SUBJECT_CHARS} characters are required.`, 'e.g. --subject "Welcome!"');
  }
  if (input.preheader !== undefined && input.preheader.length > MAX_PREHEADER_CHARS) {
    invalid(`preheader is ${input.preheader.length} chars; the limit is ${MAX_PREHEADER_CHARS}.`);
  }
  if (input.description !== undefined && input.description.length > MAX_DESCRIPTION_CHARS) {
    invalid(`description is ${input.description.length} chars; the limit is ${MAX_DESCRIPTION_CHARS}.`);
  }
  if (input.category !== undefined && input.category.length > MAX_CATEGORY_CHARS) {
    invalid(`category is ${input.category.length} chars; the limit is ${MAX_CATEGORY_CHARS}.`);
  }
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.length > MAX_TAGS) {
      invalid(`Invalid tags: at most ${MAX_TAGS} are allowed.`);
    }
    for (const tag of input.tags) {
      if (typeof tag !== 'string' || tag.length === 0 || tag.length > MAX_TAG_CHARS) {
        invalid(`Invalid tag ${JSON.stringify(tag)}: 1–${MAX_TAG_CHARS} characters each.`);
      }
    }
  }
  if (input.variables !== undefined) {
    if (!Array.isArray(input.variables) || input.variables.length > MAX_VARIABLES) {
      invalid(`Invalid variables: at most ${MAX_VARIABLES} are allowed.`);
    }
    const seen = new Set<string>();
    for (const variable of input.variables) {
      if (
        typeof variable !== 'object' ||
        variable === null ||
        typeof variable.name !== 'string' ||
        !VARIABLE_NAME_PATTERN.test(variable.name) ||
        variable.name.length > MAX_VARIABLE_NAME_CHARS
      ) {
        invalid(
          `Invalid variable name ${JSON.stringify(variable?.name)}: use [A-Za-z_][A-Za-z0-9_]*, max ${MAX_VARIABLE_NAME_CHARS} chars.`,
        );
      }
      if (seen.has(variable.name)) invalid(`Duplicate variable name '${variable.name}'.`);
      seen.add(variable.name);
      if (variable.required !== undefined && typeof variable.required !== 'boolean') {
        invalid(`Invalid 'required' for variable '${variable.name}': must be a boolean.`);
      }
    }
  }
  if (input.status !== undefined && input.status !== 'draft' && input.status !== 'active') {
    invalid(`Invalid status ${JSON.stringify(input.status)}: use 'draft' or 'active'.`);
  }
  if (typeof input.sourceAgent !== 'string' || input.sourceAgent.trim() === '') {
    invalid('sourceAgent is required: pass --agent <name>.', 'e.g. --agent lifecycle-bot');
  }

  const body: PublishRequestBody = {
    slug: input.slug,
    name: input.name,
    subject,
    html: input.html,
  };
  if (input.description !== undefined) body.description = input.description;
  if (input.category !== undefined) body.category = input.category;
  if (input.tags !== undefined) body.tags = [...input.tags];
  if (input.preheader !== undefined) body.preheader = input.preheader;
  if (input.variables !== undefined) {
    body.variables = input.variables.map((variable) => ({
      name: variable.name,
      required: variable.required ?? false,
      ...(variable.example === undefined ? {} : { example: variable.example }),
    }));
  }
  return body;
}

/** The exact request `publishTemplate` would send, without sending it. */
export function planPublish(
  input: TemplateInput,
  options: PublishOptions = {},
  env: Record<string, string | undefined> = process.env,
): PublishPlan {
  const body = validateInput(input);
  const transport = resolveTransport(options, env, {
    requireApiKey: false,
    allowDefaultBaseUrl: true,
  });
  const idempotencyKey = options.idempotencyKey ?? deriveIdempotencyKey({ html: body.html, subject: body.subject });
  return {
    dryRun: true,
    method: 'POST',
    url: `${transport.baseUrl}/templates`,
    idempotencyKey,
    headers: {
      'content-type': 'application/json',
      'x-api-key': '[redacted]',
      'idempotency-key': idempotencyKey,
    },
    body,
  };
}

interface ParsedResponse {
  status: number;
  statusText: string;
  body: unknown;
  requestId: string | null;
  retryAfter: string | null;
}

const RETRYABLE_STATUS = (status: number): boolean => status === 429 || (status >= 500 && status <= 599);

const SERVER_CODES = new Set<string>([
  'invalid_request',
  'missing_idempotency_key',
  'unauthenticated',
  'invalid_api_key',
  'forbidden',
  'not_found',
  'method_not_allowed',
  'conflict',
  'payload_too_large',
  'unsupported_media_type',
  'rate_limited',
  'bad_gateway',
  'gateway_timeout',
  'internal',
  'service_unavailable',
]);

function normalizeErrorCode(raw: unknown, status: number): GalleryErrorCode {
  if (typeof raw === 'string' && SERVER_CODES.has(raw)) {
    // Client-facing codes we model; unmapped server codes degrade to a status class.
    const mapped: Record<string, GalleryErrorCode> = {
      bad_gateway: 'server_error',
      gateway_timeout: 'server_error',
      internal: 'server_error',
      service_unavailable: 'server_error',
      method_not_allowed: 'invalid_request',
    };
    return mapped[raw] ?? (raw as GalleryErrorCode);
  }
  return codeFromStatus(status);
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return null;
}

function delayFor(attemptIndex: number, retryAfter: string | null, transport: ResolvedTransport): number {
  const fromHeader = parseRetryAfter(retryAfter);
  if (fromHeader !== null) return Math.min(fromHeader, transport.maxRetryDelayMs);
  const base = BACKOFF_MS[Math.min(attemptIndex, BACKOFF_MS.length - 1)] ?? BACKOFF_MS[0];
  const jittered = base * (0.5 + transport.random() * 0.5);
  return Math.min(Math.round(jittered), transport.maxRetryDelayMs);
}

async function readResponse(response: Response, scrub: (v: string) => string): Promise<ParsedResponse> {
  const header = response.headers.get('x-request-id');
  let text = '';
  try {
    text = await response.text();
  } catch {
    text = '';
  }
  let body: unknown = null;
  if (text.trim() !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: scrub(text.slice(0, 500)) };
    }
  }
  return {
    status: response.status,
    statusText: scrub(response.statusText ?? ''),
    body,
    requestId: header && header.trim() !== '' ? header : null,
    retryAfter: response.headers.get('retry-after'),
  };
}

function toResult(parsed: ParsedResponse, scrub: (v: string) => string): PublishResult {
  const envelope = parsed.body as
    | {
        template_id?: unknown;
        slug?: unknown;
        version?: unknown;
        url?: unknown;
        replayed?: unknown;
        content_hash?: unknown;
        thumbnail_url?: unknown;
      }
    | null;
  if (
    !envelope ||
    typeof envelope.template_id !== 'string' ||
    typeof envelope.slug !== 'string' ||
    typeof envelope.version !== 'number'
  ) {
    throw new GalleryError({
      code: 'invalid_response',
      status: parsed.status,
      requestId: parsed.requestId,
      message: scrub(
        `The API returned ${parsed.status} but the body is not a publish result (missing template_id/slug/version).`,
      ),
    });
  }
  return {
    templateId: envelope.template_id,
    slug: envelope.slug,
    version: envelope.version,
    url: typeof envelope.url === 'string' ? envelope.url : '',
    replayed: envelope.replayed === true,
    contentHash: typeof envelope.content_hash === 'string' ? envelope.content_hash : '',
    thumbnailUrl: typeof envelope.thumbnail_url === 'string' ? envelope.thumbnail_url : null,
  };
}

function toError(parsed: ParsedResponse, scrub: (v: string) => string): GalleryError {
  const envelope = parsed.body as { error?: { code?: unknown; message?: unknown; request_id?: unknown } } | null;
  const serverError = envelope?.error;
  const code = normalizeErrorCode(serverError?.code, parsed.status);
  const requestId =
    (typeof serverError?.request_id === 'string' ? serverError.request_id : null) ?? parsed.requestId;
  const message =
    typeof serverError?.message === 'string' && serverError.message.trim() !== ''
      ? serverError.message
      : `The API responded ${parsed.status}${parsed.statusText ? ` ${parsed.statusText}` : ''}.`;
  return new GalleryError({
    code,
    status: parsed.status,
    requestId,
    message: scrub(message),
    fix: fixForCode(code) ?? fixForCode(codeFromStatus(parsed.status)),
  });
}

interface AttemptOutcome {
  ok: boolean;
  result?: PublishResult;
  error?: GalleryError;
  retryAfter: string | null;
}

async function attemptOnce(
  url: string,
  body: string,
  idempotencyKey: string,
  apiKey: string | null,
  transport: ResolvedTransport,
  scrub: (v: string) => string,
): Promise<AttemptOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), transport.timeoutMs);
  let response: Response;
  try {
    response = await transport.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(apiKey ? { 'x-api-key': apiKey } : {}),
        'idempotency-key': idempotencyKey,
        'user-agent': 'template-gallery-producer/1.0.0',
      },
      body,
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    const aborted = controller.signal.aborted;
    const cause = error instanceof Error ? scrub(error.message) : '';
    if (aborted) {
      return {
        ok: false,
        retryAfter: null,
        error: new GalleryError({
          code: 'timeout',
          message: scrub(`The API did not respond within ${transport.timeoutMs} ms.`),
          fix: fixForCode('timeout'),
          cause: error,
        }),
      };
    }
    return {
      ok: false,
      retryAfter: null,
      error: new GalleryError({
        code: 'network_error',
        message: scrub(`Could not reach the gallery API at ${url}${cause ? `: ${cause}` : '.'}`),
        fix: fixForCode('network_error'),
        cause: error,
      }),
    };
  }
  clearTimeout(timer);

  const parsed = await readResponse(response, scrub);
  if (response.ok) {
    return { ok: true, result: toResult(parsed, scrub), retryAfter: null };
  }
  return { ok: false, error: toError(parsed, scrub), retryAfter: parsed.retryAfter };
}

/**
 * POST one publish, with the §13.4 retry policy: at most `attempts` total
 * attempts, backoff 250 ms → 1 s → 4 s with jitter, retrying only network
 * errors, timeouts, 429 and 5xx. The same idempotency key is resent every
 * attempt, so a lost response can never become a duplicate version.
 */
export async function sendPublish(
  body: PublishRequestBody,
  idempotencyKey: string,
  transport: ResolvedTransport,
): Promise<PublishResult> {
  const scrub = makeScrubber(transport.apiKey);
  const url = `${transport.baseUrl}/templates`;
  const payload = JSON.stringify(body);

  let lastError: GalleryError | null = null;
  for (let attempt = 0; attempt < transport.attempts; attempt += 1) {
    const outcome = await attemptOnce(url, payload, idempotencyKey, transport.apiKey, transport, scrub);
    if (outcome.ok && outcome.result) return outcome.result;
    const error = outcome.error ?? new GalleryError({ code: 'invalid_response', message: 'Unknown failure.' });
    lastError = error;
    const retryable =
      error.code === 'network_error' ||
      error.code === 'timeout' ||
      (error.status !== null && RETRYABLE_STATUS(error.status));
    if (!retryable || attempt === transport.attempts - 1) throw error;
    await transport.sleep(delayFor(attempt, outcome.retryAfter, transport));
  }
  throw (
    lastError ??
    new GalleryError({ code: 'network_error', message: 'Publish failed without an error.', fix: fixForCode('network_error') })
  );
}

/** Re-export for callers that only import the client. */
export { UsageError };
