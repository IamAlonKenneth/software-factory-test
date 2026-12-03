/**
 * H1 — a proxied or stored asset must never be script-executable as a document.
 *
 * `/api/v1/preview/image?u=…evil.svg` and `/media/*.svg` are public URLs a victim
 * can open *top-level*. An SVG opened as a document runs its inline `<script>` at
 * our origin, with our credentials. The CSP below makes the response an inert,
 * sandboxed document (`default-src 'none'`, opaque origin), which changes nothing
 * for `<img>` consumers, and SVG is additionally forced to download.
 *
 * Kept in one module so the proxy and `/media` cannot drift apart.
 */

export const ASSET_CSP = "sandbox; default-src 'none'";
export const SVG_CONTENT_DISPOSITION = 'attachment; filename="image.svg"';

/** True for `image/svg+xml`, with or without parameters/case differences. */
export function isSvgContentType(contentType: string): boolean {
  return contentType.split(';')[0]!.trim().toLowerCase() === 'image/svg+xml';
}

/**
 * Security headers every asset response must carry. `X-Content-Type-Options` is
 * part of the contract, and the sandbox CSP neutralises a document view.
 */
export function assetSecurityHeaders(contentType: string): Record<string, string> {
  const headers: Record<string, string> = {
    'content-security-policy': ASSET_CSP,
    'x-content-type-options': 'nosniff',
  };
  if (isSvgContentType(contentType)) {
    headers['content-disposition'] = SVG_CONTENT_DISPOSITION;
  }
  return headers;
}
