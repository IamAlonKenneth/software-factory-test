import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEV_API_ORIGIN, DEV_SECURITY_HEADERS } from '../devSecurityHeaders';

/**
 * P3-BUG-6: the dev gallery runs on :5173 and the API on :3000, so an absolute
 * `http://127.0.0.1:3000/media/...` thumbnail is cross-origin against the dev
 * CSP. The dev config must allow that origin; production serves /media from the
 * same origin and must stay `'self' data:`.
 *
 * The production string is read from the real `web/public/_headers` file (and
 * `deploy/Caddyfile` carries an identical directive), so this test fails if
 * either side drifts.
 */
const productionHeaders = readFileSync(
  resolve(process.cwd(), 'public/_headers'),
  'utf8',
);
const devCsp = DEV_SECURITY_HEADERS['Content-Security-Policy'];

function directive(csp: string, name: string): string | undefined {
  return csp
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name} `));
}

describe('CSP img-src for gallery thumbnails (P3-BUG-6)', () => {
  it('lets the dev SPA load thumbnails from the dev API origin', () => {
    expect(directive(devCsp, 'img-src')).toBe(`img-src 'self' data: ${DEV_API_ORIGIN}`);
  });

  it('keeps the other dev directives unchanged', () => {
    expect(directive(devCsp, 'default-src')).toBe("default-src 'self'");
    expect(directive(devCsp, 'script-src')).toBe("script-src 'self' 'unsafe-inline'");
    expect(directive(devCsp, 'connect-src')).toBe("connect-src 'self' ws:");
    expect(directive(devCsp, 'frame-ancestors')).toBe("frame-ancestors 'none'");
  });

  it('keeps production same-origin only', () => {
    expect(directive(productionHeaders, 'img-src')).toBe("img-src 'self' data:");
    expect(productionHeaders).not.toContain(DEV_API_ORIGIN);
  });
});
