import type { FastifyInstance } from 'fastify';
import type { AppDeps } from './app.js';
import { assetSecurityHeaders } from './assetHeaders.js';
import { ApiError } from './errors.js';
import { assertSafeKey } from './storage/keys.js';

/**
 * §9.1 — public read route for stored assets.
 *
 * The storage volume lives in the API container, so the API is the only process
 * that can turn a key into bytes (`/assets/*` is the Vite build and must stay
 * that way). `PUBLIC_BASE_URL` therefore points at `<origin>/media`, and this
 * route serves exactly the keys the storage driver produced.
 *
 * The bytes are immutable for a given key (sha256 for proxied images, a version
 * directory for thumbnails), so the cache policy is "forever". CORP is
 * `cross-origin` because thumbnails are rendered inside the `sandbox=""` preview
 * iframe, whose origin is opaque (P3-BUG-1).
 */

export const MEDIA_PREFIX = '/media';
export const MEDIA_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const MEDIA_CORP = 'cross-origin';

const CONTENT_TYPES: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

/** Content type from the key's extension; never from request input. */
export function mediaContentType(key: string): string {
  const dot = key.lastIndexOf('.');
  if (dot < 0) return 'application/octet-stream';
  return CONTENT_TYPES[key.slice(dot).toLowerCase()] ?? 'application/octet-stream';
}

function rejectKey(key: string): never {
  throw new ApiError('not_found', 404, 'Stored asset not found.');
}

/**
 * Defence in depth, before the storage driver sees the key: a path with an
 * empty, `.` or `..` segment, a backslash, a null byte or an absolute path can
 * never name an object inside the storage root. `assertSafeKey` then re-checks
 * the character set and the `..` sequence, exactly like the write path.
 */
export function parseMediaKey(raw: string | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0) rejectKey('');
  if (raw.includes('\0') || raw.includes('\\') || raw.startsWith('/')) rejectKey(raw);
  // Percent-encoded segments are decoded by the router; anything still encoded
  // (`%2e`, `%2f`, …) is not a character set we ever write, so refuse it.
  if (raw.includes('%')) rejectKey(raw);
  const segments = raw.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    rejectKey(raw);
  }
  try {
    assertSafeKey(raw);
  } catch {
    rejectKey(raw);
  }
  return raw;
}

export function registerMediaRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.get(`${MEDIA_PREFIX}/*`, async (request, reply) => {
    const params = request.params as Record<string, string | undefined>;
    const key = parseMediaKey(params['*']);

    // With the s3 driver the bytes live in the bucket; the bucket must be
    // exposed through a CDN (the driver already builds URLs from CDN_BASE_URL).
    if (deps.storage.kind === 's3') {
      throw new ApiError(
        'not_implemented',
        501,
        'Stored assets are not served by the API with STORAGE_DRIVER=s3. ' +
          'Set CDN_BASE_URL to a public origin for the bucket (or serve the bucket through a CDN) ' +
          'and point PUBLIC_BASE_URL at it.',
      );
    }

    const bytes = await deps.storage.get(key);
    if (!bytes) rejectKey(key);

    const contentType = mediaContentType(key);
    const assetHeaders = assetSecurityHeaders(contentType);
    reply
      .header('content-type', contentType)
      .header('cache-control', MEDIA_CACHE_CONTROL)
      // H1: every stored asset is a document-inert, sandboxed response; an SVG
      // is additionally forced to download so `/media/*.svg` cannot run script
      // at our origin when opened top-level.
      .header('content-security-policy', assetHeaders['content-security-policy']!)
      .header('x-content-type-options', assetHeaders['x-content-type-options']!)
      // Opaque-origin iframe (sandbox="") must be allowed to embed the bytes.
      .header('cross-origin-resource-policy', MEDIA_CORP);
    if (assetHeaders['content-disposition']) {
      reply.header('content-disposition', assetHeaders['content-disposition']);
    }
    return reply.send(bytes);
  });
}
