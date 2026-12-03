import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  MEDIA_CACHE_CONTROL,
  MEDIA_CORP,
  MEDIA_PREFIX,
  mediaContentType,
  parseMediaKey,
} from '../src/media.js';
import { loadConfig } from '../src/app.js';
import { createStorage, type StorageDriver } from '../src/storage/index.js';
import { makeApp, type TestContext } from './helpers.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const createdKeys: string[] = [];
const cleanupPaths: string[] = [];

async function putAsset(
  ctx: TestContext,
  key: string,
  body: Buffer,
  contentType = 'image/png',
): Promise<void> {
  await ctx.app.appDeps.storage.put(key, body, contentType);
  createdKeys.push(key);
}

afterAll(async () => {
  for (const key of createdKeys) {
    try {
      await fs.unlink(path.resolve('./var/test-storage', key));
    } catch {
      // already gone
    }
  }
  for (const file of cleanupPaths) {
    try {
      await fs.unlink(file);
    } catch {
      // already gone
    }
  }
});

describe('GET /media/* — public read route for stored assets (P3-BUG-2)', () => {
  it('serves the stored bytes with the immutable contract headers', async () => {
    const ctx = await makeApp();
    try {
      const digest = createHash('sha256').update(PNG).digest('hex');
      const key = `assets/${digest}.png`;
      await putAsset(ctx, key, PNG, 'image/png');

      const response = await ctx.app.inject({ method: 'GET', url: `${MEDIA_PREFIX}/${key}` });
      expect(response.statusCode).toBe(200);
      expect(Buffer.from(response.rawPayload)).toEqual(PNG);
      expect(response.headers['content-type']).toBe('image/png');
      expect(response.headers['cache-control']).toBe(MEDIA_CACHE_CONTROL);
      expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['cross-origin-resource-policy']).toBe(MEDIA_CORP);
      expect(response.headers['cross-origin-resource-policy']).toBe('cross-origin');
      expect(response.headers['set-cookie']).toBeUndefined();
    } finally {
      await ctx.close();
    }
  });

  it('serves a nested thumbnail key with the content type from its extension', async () => {
    const ctx = await makeApp();
    try {
      const key = 'templates/00000000-0000-4000-8000-000000000000/versions/1/thumbnail.webp';
      const webp = Buffer.from('RIFF....WEBP', 'utf8');
      await putAsset(ctx, key, webp, 'image/webp');

      const response = await ctx.app.inject({ method: 'GET', url: `${MEDIA_PREFIX}/${key}` });
      expect(response.statusCode).toBe(200);
      expect(Buffer.from(response.rawPayload)).toEqual(webp);
      expect(response.headers['content-type']).toBe('image/webp');
    } finally {
      await ctx.close();
    }
  });

  it('404s an unknown key with the standard error envelope', async () => {
    const ctx = await makeApp();
    try {
      const response = await ctx.app.inject({
        method: 'GET',
        url: `${MEDIA_PREFIX}/assets/${'0'.repeat(64)}`,
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe('not_found');
    } finally {
      await ctx.close();
    }
  });

  it('answers 501 and names CDN_BASE_URL when the driver is s3', async () => {
    // The bytes live in the bucket with s3; only a CDN can serve them.
    const s3Stub: StorageDriver = {
      kind: 's3',
      put: async () => undefined,
      get: async () => {
        throw new Error('the media route must not read through the s3 driver');
      },
      delete: async () => undefined,
      publicUrl: (key) => `https://cdn.example.com/${key}`,
      health: async () => true,
    };
    const ctx = await makeApp({ storage: s3Stub });
    try {
      const response = await ctx.app.inject({
        method: 'GET',
        url: `${MEDIA_PREFIX}/templates/x/versions/1/thumbnail.webp`,
      });
      expect(response.statusCode).toBe(501);
      expect(response.json().error.code).toBe('not_implemented');
      expect(response.json().error.message).toContain('CDN_BASE_URL');
    } finally {
      await ctx.close();
    }
  });
});

describe('path traversal is impossible (P3-BUG-2)', () => {
  const refusals = [
    '..%2f..%2f..%2fetc%2fpasswd',
    '..%2F..%2F..%2Fetc%2Fpasswd',
    '%2e%2e%2f%2e%2e%2fetc%2fpasswd',
    '..%252f..%252fetc%252fpasswd',
    'assets%2f..%2f..%2fetc%2fpasswd',
    'assets/%2e%2e/%2e%2e/etc/passwd',
    '..',
    '../secret.png',
    'assets/../../etc/passwd',
    'assets/%00.png',
    'assets/%00/thumbnail.webp',
    '%2Fetc%2Fpasswd',
    'assets//thumbnail.webp',
    'assets/./thumbnail.webp',
    'assets/..%5c..%5cetc%5cpasswd',
  ];

  it.each(refusals)('refuses %s without reading outside the storage root', async (suffix) => {
    const ctx = await makeApp();
    // A real file one level above the storage root: a traversal that worked
    // would leak this marker.
    const outside = path.resolve('./var/outside-storage-secret.txt');
    cleanupPaths.push(outside);
    await fs.mkdir(path.dirname(outside), { recursive: true });
    await fs.writeFile(outside, 'OUTSIDE-THE-STORAGE-ROOT');

    try {
      const response = await ctx.app.inject({ method: 'GET', url: `${MEDIA_PREFIX}/${suffix}` });
      expect([400, 404], `${suffix} -> ${response.statusCode}`).toContain(response.statusCode);
      expect(response.body).not.toContain('OUTSIDE-THE-STORAGE-ROOT');
      expect(response.body).not.toContain('root:');
    } finally {
      await ctx.close();
    }
  });

  it('rejects the hostile keys in parseMediaKey directly', () => {
    for (const key of ['../x', '/etc/passwd', 'a//b', 'a/./b', 'a\\b', 'a\0b', '%2e%2e/x', '']) {
      expect(() => parseMediaKey(key), JSON.stringify(key)).toThrowError(
        expect.objectContaining({ statusCode: 404 }),
      );
    }
    expect(parseMediaKey('assets/abc.png')).toBe('assets/abc.png');
  });
});

describe('H1 — stored assets are sandboxed and SVG is forced to download', () => {
  it('sends the sandbox CSP on every asset and no download prompt for a PNG', async () => {
    const ctx = await makeApp();
    try {
      const key = `assets/${createHash('sha256').update(PNG).digest('hex')}.png`;
      await putAsset(ctx, key, PNG, 'image/png');

      const response = await ctx.app.inject({ method: 'GET', url: `${MEDIA_PREFIX}/${key}` });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['cross-origin-resource-policy']).toBe(MEDIA_CORP);
      expect(response.headers['content-disposition']).toBeUndefined();
    } finally {
      await ctx.close();
    }
  });

  it('forces an SVG asset to download so /media/*.svg cannot run script as a document', async () => {
    const ctx = await makeApp();
    try {
      const svg = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>document.title="pwn"</script></svg>',
      );
      const key = `assets/${createHash('sha256').update(svg).digest('hex')}.svg`;
      await putAsset(ctx, key, svg, 'image/svg+xml');

      const response = await ctx.app.inject({ method: 'GET', url: `${MEDIA_PREFIX}/${key}` });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('image/svg+xml');
      expect(response.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
      expect(response.headers['content-disposition']).toBe('attachment; filename="image.svg"');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
    } finally {
      await ctx.close();
    }
  });
});

describe('PUBLIC_BASE_URL now points at /media (P3-BUG-2)', () => {
  it('defaults to http://127.0.0.1:3000/media and builds <base>/<key>', () => {
    const config = loadConfig({
      ADMIN_PASSWORD: 'test-admin-password',
      SESSION_SECRET: 'test-session-secret-not-for-production',
    });
    expect(config.publicBaseUrl).toBe('http://127.0.0.1:3000/media');

    const storage = createStorage('fs', './var/test-storage', config.publicBaseUrl);
    expect(storage.publicUrl('assets/abc.png')).toBe('http://127.0.0.1:3000/media/assets/abc.png');
  });

  it('maps an extension to the content type and falls back to octet-stream', () => {
    expect(mediaContentType('a/b/c.webp')).toBe('image/webp');
    expect(mediaContentType('a/b/c.PNG')).toBe('image/png');
    expect(mediaContentType('a/b/c.svg')).toBe('image/svg+xml');
    expect(mediaContentType('a/b/c.bin')).toBe('application/octet-stream');
    expect(mediaContentType('no-extension')).toBe('application/octet-stream');
  });
});
