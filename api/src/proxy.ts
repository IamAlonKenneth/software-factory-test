import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppDeps } from './app.js';
import { ApiError } from './errors.js';
import { contentAddress } from './storage/index.js';

/**
 * §8.3 / ADR 0004 D1 — the one and only outbound fetch of an agent-chosen URL.
 *
 * Everything in this module is default-deny. The guards are pure functions where
 * possible (`isBlockedAddress`, `validateProxyUrl`) so they can be unit-tested
 * without a network, and the actual hop is injected (`fetchImpl`, `resolveHost`)
 * so route tests never touch DNS or the internet.
 */

export const PROXY_PATH = '/api/v1/preview/image';

/** Response caching contract for the proxy (immutable bytes, one day). */
export const PROXY_CACHE_CONTROL = 'public, max-age=86400, immutable';

export const PROXY_LIMITS = {
  connectTimeoutMs: 3000,
  totalTimeoutMs: 5000,
  maxBytes: 5 * 1024 * 1024,
  /** One redirect hop, re-validated; a second redirect is a 502. */
  maxRedirects: 1,
  /** §8.3: `u -> sha256` memo, per process, so repeat views never re-fetch. */
  memoTtlMs: 5 * 60_000,
} as const;

const PROXY_USER_AGENT = 'template-gallery-preview-proxy/1.0';

// ---------------------------------------------------------------------------
// Address classification (pure)
// ---------------------------------------------------------------------------

function parseIpv4(input: string): number[] | null {
  const parts = input.split('.');
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    bytes.push(value);
  }
  return bytes;
}

function parseIpv6(input: string): number[] | null {
  let address = input;

  // An embedded dotted-quad tail (`::ffff:127.0.0.1`) becomes two hex groups.
  const lastColon = address.lastIndexOf(':');
  const tail = address.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    const high = ((v4[0] << 8) | v4[1]).toString(16);
    const low = ((v4[2] << 8) | v4[3]).toString(16);
    address = `${address.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = address.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] === '' ? [] : halves[0].split(':');
  const rest = halves.length === 2 && halves[1] !== '' ? halves[1].split(':') : [];

  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - rest.length;
    if (missing < 0) return null;
    groups = [...head, ...Array.from({ length: missing }, () => '0'), ...rest];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;

  const bytes: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    const value = Number.parseInt(group, 16);
    bytes.push((value >> 8) & 0xff, value & 0xff);
  }
  return bytes;
}

/** Parses a literal IPv4/IPv6 address (brackets and `%zone` accepted); null if not an address. */
export function parseIp(input: string): number[] | null {
  let address = input.trim();
  if (address.startsWith('[') && address.endsWith(']')) address = address.slice(1, -1);
  const zone = address.indexOf('%');
  if (zone >= 0) address = address.slice(0, zone);

  const version = isIP(address);
  if (version === 4) return parseIpv4(address);
  if (version === 6) return parseIpv6(address);
  return null;
}

function isBlockedIpv4(bytes: number[]): boolean {
  const [a, b] = bytes;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10/8
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local incl. 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 (CGNAT)
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

function isBlockedIpv6(bytes: number[]): boolean {
  // ::ffff:a.b.c.d — IPv4-mapped, judged by the embedded IPv4 address.
  if (bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isBlockedIpv4(bytes.slice(12));
  }
  // :: and ::1
  if (bytes.every((byte) => byte === 0)) return true;
  if (bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1) return true;
  // ::a.b.c.d — deprecated IPv4-compatible form, same judgement.
  if (bytes.slice(0, 12).every((byte) => byte === 0)) return isBlockedIpv4(bytes.slice(12));
  // 64:ff9b::/96 — NAT64, judge the embedded IPv4 address.
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes.slice(4, 12).every((byte) => byte === 0)
  ) {
    return isBlockedIpv4(bytes.slice(12));
  }
  if ((bytes[0] & 0xfe) === 0xfc) return true; // fc00::/7 unique-local
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true; // fe80::/10 link-local
  return false;
}

/**
 * True when the address is loopback, RFC1918, link-local, unique-local,
 * `0.0.0.0/8`, the cloud metadata endpoint, or otherwise not a public unicast
 * address. Unparsable input fails closed.
 */
export function isBlockedAddress(input: string): boolean {
  const bytes = parseIp(input);
  if (!bytes) return true;
  return bytes.length === 4 ? isBlockedIpv4(bytes) : isBlockedIpv6(bytes);
}

// ---------------------------------------------------------------------------
// URL policy (pure)
// ---------------------------------------------------------------------------

export interface UrlPolicy {
  /** Dev/test only: allow `http:`. Production never sets this. */
  allowInsecure?: boolean;
}

/**
 * Guard 1 + 2: `u` must be present, absolute, and `https` (or `http` with the
 * explicit dev-only opt-in). Throws `ApiError(400 invalid_request)`.
 */
export function validateProxyUrl(raw: unknown, policy: UrlPolicy = {}): URL {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ApiError(
      'invalid_request',
      400,
      'Query parameter "u" is required and must be an absolute URL.',
    );
  }

  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ApiError('invalid_request', 400, 'Query parameter "u" is not a valid absolute URL.');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ApiError('invalid_request', 400, 'Only http(s) image URLs can be proxied.');
  }
  if (url.protocol === 'http:' && policy.allowInsecure !== true) {
    throw new ApiError(
      'invalid_request',
      400,
      'Plain http image URLs are refused; use https (ALLOW_INSECURE_PROXY is dev-only).',
    );
  }
  if (url.username !== '' || url.password !== '') {
    throw new ApiError('invalid_request', 400, 'Image URLs must not embed credentials.');
  }
  if (url.hostname === '') {
    throw new ApiError('invalid_request', 400, 'Query parameter "u" has no host.');
  }
  return url;
}

// ---------------------------------------------------------------------------
// DNS guard
// ---------------------------------------------------------------------------

export type HostResolver = (hostname: string) => Promise<string[]>;

async function defaultResolveHost(hostname: string): Promise<string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

function forbiddenAddress(): ApiError {
  return new ApiError(
    'forbidden',
    403,
    'Refusing to proxy an image from a private or reserved address.',
  );
}

/**
 * Guard 3: resolve first and refuse if *any* resolved address is blocked. IP
 * literals are judged directly instead of being sent to the resolver.
 */
export async function assertPublicHost(hostname: string, resolveHost: HostResolver): Promise<void> {
  const literal = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;

  if (isIP(literal) !== 0) {
    if (isBlockedAddress(literal)) throw forbiddenAddress();
    return;
  }

  let addresses: string[];
  try {
    addresses = await resolveHost(literal);
  } catch {
    throw new ApiError('bad_gateway', 502, 'The image host could not be resolved.');
  }
  if (addresses.length === 0 || addresses.some((address) => isBlockedAddress(address))) {
    throw forbiddenAddress();
  }
}

// ---------------------------------------------------------------------------
// Fetch with redirects, timeouts and a size cap
// ---------------------------------------------------------------------------

export type ProxyFetch = (url: string, init: RequestInit) => Promise<Response>;

class ConnectTimeoutError extends Error {}
class TotalTimeoutError extends Error {}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function rawContentType(response: Response): string {
  return (response.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
}

/** Rejects as soon as the signal aborts, even if the wrapped promise never settles. */
function abortRace<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason ?? new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

async function readBodyCapped(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') {
    const buffer = Buffer.from(await abortRace(response.arrayBuffer(), signal));
    if (buffer.byteLength > maxBytes) {
      throw new ApiError('payload_too_large', 413, 'The image exceeds the 5 MB proxy limit.');
    }
    return buffer;
  }

  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await abortRace(reader.read(), signal);
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ApiError('payload_too_large', 413, 'The image exceeds the 5 MB proxy limit.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

interface FetchContext {
  fetchImpl: ProxyFetch;
  resolveHost: HostResolver;
  allowInsecure: boolean;
  connectTimeoutMs: number;
  totalTimeoutMs: number;
  maxBytes: number;
  maxRedirects: number;
}

async function fetchImageOnce(
  url: URL,
  controller: AbortController,
  context: FetchContext,
): Promise<Response> {
  // "Connect" = time to response headers. The overall budget is enforced by
  // the caller's total timer; whichever fires first wins.
  const connectTimer = setTimeout(
    () => controller.abort(new ConnectTimeoutError()),
    context.connectTimeoutMs,
  );
  try {
    return await context.fetchImpl(url.toString(), {
      redirect: 'manual',
      signal: controller.signal,
      headers: { accept: 'image/*', 'user-agent': PROXY_USER_AGENT },
    });
  } finally {
    clearTimeout(connectTimer);
  }
}

/**
 * Guards 4–7, in order: at most one re-validated redirect (502 past that),
 * 3 s connect / 5 s total (504), 5 MB cap (413), `image/*` only (415).
 */
async function fetchImage(
  start: URL,
  context: FetchContext,
): Promise<{ bytes: Buffer; contentType: string }> {
  const deadline = Date.now() + context.totalTimeoutMs;
  let current = start;
  let hops = 0;

  for (;;) {
    const controller = new AbortController();
    const totalTimer = setTimeout(
      () => controller.abort(new TotalTimeoutError()),
      Math.max(1, deadline - Date.now()),
    );

    try {
      const response = await fetchImageOnce(current, controller, context);

      if (isRedirect(response.status)) {
        if (hops >= context.maxRedirects) {
          throw new ApiError('bad_gateway', 502, 'The image URL redirected more than once.');
        }
        const location = response.headers.get('location');
        if (!location) {
          throw new ApiError('bad_gateway', 502, 'The image URL redirected without a Location.');
        }
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          throw new ApiError('bad_gateway', 502, 'The image URL redirected to an invalid location.');
        }
        // The hop is re-validated exactly like the original URL (scheme + IP).
        current = validateProxyUrl(next.toString(), { allowInsecure: context.allowInsecure });
        await assertPublicHost(current.hostname, context.resolveHost);
        hops += 1;
        continue;
      }

      // P3-BUG-4: an upstream error status is a gateway failure, not a media
      // type problem. Judge the status before looking at Content-Type so a
      // 500 text/html page maps to 502 (with the upstream status in details),
      // and only a 2xx non-image response maps to 415.
      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel().catch(() => undefined);
        throw new ApiError(
          'bad_gateway',
          502,
          'The image host returned an error response.',
          { upstream_status: response.status },
        );
      }

      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > context.maxBytes) {
        throw new ApiError('payload_too_large', 413, 'The image exceeds the 5 MB proxy limit.');
      }

      const bytes = await readBodyCapped(response, context.maxBytes, controller.signal);
      const contentType = rawContentType(response);
      if (!/^image\//i.test(contentType)) {
        throw new ApiError('unsupported_media_type', 415, 'The URL did not return an image.');
      }
      return { bytes, contentType };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (controller.signal.aborted) {
        const reason = controller.signal.reason;
        if (reason instanceof ConnectTimeoutError) {
          throw new ApiError(
            'gateway_timeout',
            504,
            'The image host did not respond within the 3 s connect budget.',
          );
        }
        throw new ApiError('gateway_timeout', 504, 'The image fetch exceeded the 5 s budget.');
      }
      throw new ApiError('bad_gateway', 502, 'The image could not be fetched.');
    } finally {
      clearTimeout(totalTimer);
    }
  }
}

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

export interface ProxyCacheEntry {
  key: string;
  contentType: string;
  expiresAt: number;
}

export interface ProxyRouteOptions {
  /** Injectable network hop. Tests pass a stub; production uses global fetch. */
  fetchImpl?: ProxyFetch;
  /** Injectable DNS. Tests pass a stub so no lookup leaves the process. */
  resolveHost?: HostResolver;
  allowInsecure?: boolean;
  connectTimeoutMs?: number;
  totalTimeoutMs?: number;
  maxBytes?: number;
  now?: () => number;
  memo?: Map<string, ProxyCacheEntry>;
}

function sendImage(reply: FastifyReply, bytes: Buffer, contentType: string): FastifyReply {
  return reply
    .header('content-type', contentType)
    .header('cache-control', PROXY_CACHE_CONTROL)
    .header('x-content-type-options', 'nosniff')
    // P3-BUG-1: the preview iframe is `sandbox=""`, i.e. an opaque origin, so
    // helmet's default `same-origin` CORP makes the browser discard the image
    // even though it fetched it from our origin with 200. Override CORP for
    // this route only; every other API response keeps `same-origin`.
    .header('cross-origin-resource-policy', 'cross-origin')
    // No request cookies are forwarded and no Set-Cookie is ever emitted.
    .send(bytes);
}

export function registerProxyRoutes(
  app: FastifyInstance,
  deps: AppDeps,
  options: ProxyRouteOptions = {},
): void {
  const context: FetchContext = {
    fetchImpl: options.fetchImpl ?? (globalThis.fetch as ProxyFetch),
    resolveHost: options.resolveHost ?? defaultResolveHost,
    allowInsecure: options.allowInsecure ?? deps.config.allowInsecureProxy,
    connectTimeoutMs: options.connectTimeoutMs ?? PROXY_LIMITS.connectTimeoutMs,
    totalTimeoutMs: options.totalTimeoutMs ?? PROXY_LIMITS.totalTimeoutMs,
    maxBytes: options.maxBytes ?? PROXY_LIMITS.maxBytes,
    maxRedirects: PROXY_LIMITS.maxRedirects,
  };
  const memo = options.memo ?? new Map<string, ProxyCacheEntry>();
  const now = options.now ?? Date.now;

  app.get(PROXY_PATH, async (request, reply) => {
    const query = (request.query ?? {}) as { u?: unknown };

    // Guards 1–2: shape and scheme.
    const url = validateProxyUrl(query.u, { allowInsecure: context.allowInsecure });

    // Cache hit: serve the stored bytes, no DNS, no outbound request.
    const memoKey = url.toString();
    const cached = memo.get(memoKey);
    if (cached && cached.expiresAt > now()) {
      const stored = await deps.storage.get(cached.key);
      if (stored) return sendImage(reply, stored, cached.contentType);
      memo.delete(memoKey);
    }

    // Guard 3: resolve and refuse private/reserved targets.
    await assertPublicHost(url.hostname, context.resolveHost);

    // Guards 4–7 while fetching.
    const { bytes, contentType } = await fetchImage(url, context);

    // Content-addressed cache: the key is sha256(bytes), never the URL.
    const key = `assets/${contentAddress(bytes)}`;
    await deps.storage.put(key, bytes, contentType);
    memo.set(memoKey, { key, contentType, expiresAt: now() + PROXY_LIMITS.memoTtlMs });

    return sendImage(reply, bytes, contentType);
  });
}
