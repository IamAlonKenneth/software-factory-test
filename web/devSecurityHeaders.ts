/**
 * Dev/preview security headers for `web/vite.config.ts`.
 *
 * SECURITY M3: dev needs `'unsafe-inline'` for the React refresh preamble and the
 * Vite client; production (`web/public/_headers` + `docs/deploy/security-headers.md`)
 * drops it. `frame-ancestors 'none'` is the literal form of helmet's frameguard on
 * the API, since only the SPA serves documents.
 *
 * P3-BUG-6: dev topology is SPA :5173 + API :3000, so an absolute
 * `http://127.0.0.1:3000/media/...` thumbnail is cross-origin. Only the dev
 * `img-src` admits that origin; production serves /media from the same origin and
 * `web/public/_headers` + `deploy/Caddyfile` stay `'self' data:`.
 *
 * Kept in a plain module (no Vite/esbuild imports) so a unit test can assert the
 * exact strings in a jsdom environment.
 */
export const DEV_API_ORIGIN = 'http://127.0.0.1:3000';

export const DEV_SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    `img-src 'self' data: ${DEV_API_ORIGIN}; font-src 'self'; connect-src 'self' ws:; ` +
    "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};
