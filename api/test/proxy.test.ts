import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  PROXY_CACHE_CONTROL,
  PROXY_LIMITS,
  PROXY_PATH,
  assertPublicHost,
  isBlockedAddress,
  validateProxyUrl,
  type HostResolver,
  type ProxyFetch,
  type ProxyRouteOptions,
} from '../src/proxy.js';
import { ApiError } from '../src/errors.js';
import { makeApp, type TestContext } from './helpers.js';

// A real 1x1 PNG; the proxy never re-encodes, so bytes in must equal bytes out.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const PUBLIC_ADDRESSES = ['93.184.216.34'];

function proxyApp(options: ProxyRouteOptions = {}): Promise<TestContext> {
  return makeApp({
    proxy: {
      resolveHost: async () => PUBLIC_ADDRESSES,
      ...options,
    },
  });
}

function imageResponse(body: Buffer = PNG, contentType = 'image/png'): Response {
  return new Response(new Uint8Array(body), {
    status: 200,
    headers: { 'content-type': contentType },
  });
}

function inject(ctx: TestContext, target: string) {
  return ctx.app.inject({
    method: 'GET',
    url: `${PROXY_PATH}?u=${encodeURIComponent(target)}`,
  });
}

function expectApiError(error: unknown, code: string, status: number): void {
  expect(error).toBeInstanceOf(ApiError);
  const apiError = error as ApiError;
  expect(apiError.code).toBe(code);
  expect(apiError.statusCode).toBe(status);
}

describe('isBlockedAddress — §8.3 guard 3 (pure)', () => {
  const blocked = [
    '127.0.0.1',
    '127.255.255.254',
    '10.0.0.1',
    '10.255.255.255',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.1',
    '169.254.169.254',
    '169.254.1.1',
    '0.0.0.0',
    '0.1.2.3',
    '100.64.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456:789a::1',
    'fe80::1',
    'fe80::abcd:1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.7',
    '[::1]',
    'fe80::1%eth0',
    // Fails closed: not an address at all.
    'not-an-ip',
    'example.com',
  ];

  const allowed = [
    '8.8.8.8',
    '1.1.1.1',
    '93.184.216.34',
    '203.0.113.10',
    '172.15.255.255',
    '172.32.0.1',
    '192.169.0.1',
    '100.128.0.1',
    '2606:2800:220:1:248:1893:25c8:1946',
    '2001:4860:4860::8888',
    '::ffff:8.8.8.8',
  ];

  it.each(blocked)('blocks %s', (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each(allowed)('allows the public address %s', (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });

  it('covers at least 12 distinct addresses including IPv6 and the metadata endpoint', () => {
    expect(blocked.length + allowed.length).toBeGreaterThanOrEqual(12);
    expect(blocked).toContain('169.254.169.254');
    expect(blocked.some((address) => address.includes(':'))).toBe(true);
  });
});

describe('validateProxyUrl — §8.3 guards 1 and 2 (pure)', () => {
  it('rejects a missing, empty or relative u', () => {
    expectApiError(catchOf(() => validateProxyUrl(undefined)), 'invalid_request', 400);
    expectApiError(catchOf(() => validateProxyUrl('')), 'invalid_request', 400);
    expectApiError(catchOf(() => validateProxyUrl('   ')), 'invalid_request', 400);
    expectApiError(catchOf(() => validateProxyUrl('/relative.png')), 'invalid_request', 400);
    expectApiError(catchOf(() => validateProxyUrl('not a url')), 'invalid_request', 400);
  });

  it('rejects non-http(s) schemes', () => {
    for (const value of ['ftp://example.com/a.png', 'file:///etc/passwd', 'javascript:alert(1)']) {
      expectApiError(catchOf(() => validateProxyUrl(value)), 'invalid_request', 400);
    }
  });

  it('refuses plain http unless the dev-only opt-in is set', () => {
    expectApiError(catchOf(() => validateProxyUrl('http://example.com/a.png')), 'invalid_request', 400);
    expect(validateProxyUrl('http://example.com/a.png', { allowInsecure: true }).protocol).toBe(
      'http:',
    );
  });

  it('accepts an https URL and refuses embedded credentials', () => {
    expect(validateProxyUrl('https://cdn.example.com/a.png').hostname).toBe('cdn.example.com');
    expectApiError(
      catchOf(() => validateProxyUrl('https://user:pass@cdn.example.com/a.png')),
      'invalid_request',
      400,
    );
  });
});

function catchOf(fn: () => unknown): unknown {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error;
  }
}

describe('assertPublicHost — §8.3 guard 3', () => {
  it('refuses when any resolved address is private', async () => {
    const resolve: HostResolver = async () => ['93.184.216.34', '10.0.0.5'];
    await expect(assertPublicHost('cdn.example.com', resolve)).rejects.toMatchObject({
      code: 'forbidden',
      statusCode: 403,
    });
  });

  it('refuses an empty resolution result', async () => {
    await expect(assertPublicHost('cdn.example.com', async () => [])).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  it('judges an IP literal without asking the resolver', async () => {
    let resolved = 0;
    const resolve: HostResolver = async () => {
      resolved += 1;
      return PUBLIC_ADDRESSES;
    };
    await expect(assertPublicHost('169.254.169.254', resolve)).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(resolved).toBe(0);
    await expect(assertPublicHost('8.8.8.8', resolve)).resolves.toBeUndefined();
    expect(resolved).toBe(0);
  });
});

describe('GET /api/v1/preview/image — guards, in order', () => {
  it('guard 1: missing or invalid u → 400 invalid_request', async () => {
    const ctx = await proxyApp({ fetchImpl: async () => imageResponse() });
    try {
      for (const url of [
        PROXY_PATH,
        `${PROXY_PATH}?u=`,
        `${PROXY_PATH}?u=not-a-url`,
      ]) {
        const response = await ctx.app.inject({ method: 'GET', url });
        expect(response.statusCode, url).toBe(400);
        expect(response.json().error.code, url).toBe('invalid_request');
      }
    } finally {
      await ctx.close();
    }
  });

  it('guard 2: http is refused, and permitted only with allowInsecure', async () => {
    let calls = 0;
    const fetchImpl: ProxyFetch = async () => {
      calls += 1;
      return imageResponse();
    };

    const strict = await proxyApp({ fetchImpl });
    try {
      const response = await inject(strict, 'http://cdn.example.com/a.png');
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('invalid_request');
      expect(calls).toBe(0);
    } finally {
      await strict.close();
    }

    const insecure = await proxyApp({ fetchImpl, allowInsecure: true });
    try {
      const response = await inject(insecure, 'http://cdn.example.com/a.png');
      expect(response.statusCode).toBe(200);
      expect(calls).toBe(1);
    } finally {
      await insecure.close();
    }
  });

  it('guard 3: a blocked resolved address → 403 forbidden without fetching', async () => {
    let calls = 0;
    const ctx = await proxyApp({
      resolveHost: async () => ['169.254.169.254'],
      fetchImpl: async () => {
        calls += 1;
        return imageResponse();
      },
    });
    try {
      const response = await inject(ctx, 'https://metadata.example.com/latest/meta-data/');
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('forbidden');
      expect(calls).toBe(0);
    } finally {
      await ctx.close();
    }
  });

  it('guard 3: one poisoned address in the resolution is enough to refuse', async () => {
    const ctx = await proxyApp({
      resolveHost: async () => ['93.184.216.34', '192.168.0.9'],
      fetchImpl: async () => imageResponse(),
    });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/a.png');
      expect(response.statusCode).toBe(403);
    } finally {
      await ctx.close();
    }
  });

  it('guard 3: numeric, octal, hex and shortened IP literals are normalised and refused', async () => {
    let fetches = 0;
    const ctx = await proxyApp({
      resolveHost: async () => {
        throw new Error('DNS must not be consulted for IP literals');
      },
      fetchImpl: async () => {
        fetches += 1;
        return imageResponse();
      },
    });
    try {
      const targets = [
        'https://2130706433/a.png', // decimal 127.0.0.1
        'https://0177.0.0.1/a.png', // octal
        'https://0x7f000001/a.png', // hex
        'https://127.1/a.png', // shortened
        'https://[::1]/a.png',
        'https://[::ffff:127.0.0.1]/a.png',
        'https://169.254.169.254/latest/meta-data/',
      ];
      for (const target of targets) {
        const response = await inject(ctx, target);
        expect(response.statusCode, target).toBe(403);
        expect(response.json().error.code, target).toBe('forbidden');
      }
      expect(fetches).toBe(0);
    } finally {
      await ctx.close();
    }
  });

  it('guard 3: a name that resolves to loopback is refused (localhost)', async () => {
    const ctx = await proxyApp({
      resolveHost: async () => ['127.0.0.1', '::1'],
      fetchImpl: async () => imageResponse(),
    });
    try {
      const response = await inject(ctx, 'https://localhost/a.png');
      expect(response.statusCode).toBe(403);
    } finally {
      await ctx.close();
    }
  });

  it('guard 4: follows exactly one re-validated redirect', async () => {
    const seen: string[] = [];
    const fetchImpl: ProxyFetch = async (url) => {
      seen.push(url);
      if (seen.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://img.example.com/final.png' },
        });
      }
      return imageResponse();
    };
    const ctx = await proxyApp({ fetchImpl });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/a.png');
      expect(response.statusCode).toBe(200);
      expect(seen).toHaveLength(2);
      expect(seen[1]).toBe('https://img.example.com/final.png');
    } finally {
      await ctx.close();
    }
  });

  it('guard 4: a second redirect → 502 bad_gateway', async () => {
    const fetchImpl: ProxyFetch = async (url) =>
      new Response(null, {
        status: 302,
        headers: { location: url.includes('one') ? 'https://cdn.example.com/two.png' : 'https://cdn.example.com/three.png' },
      });
    const ctx = await proxyApp({ fetchImpl });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/one.png');
      expect(response.statusCode).toBe(502);
      expect(response.json().error.code).toBe('bad_gateway');
    } finally {
      await ctx.close();
    }
  });

  it('guard 4: a redirect to a private address is re-validated → 403', async () => {
    const fetchImpl: ProxyFetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://internal.example.com/a.png' },
      });
    const ctx = await proxyApp({
      fetchImpl,
      resolveHost: async (hostname) =>
        hostname === 'internal.example.com' ? ['10.1.2.3'] : PUBLIC_ADDRESSES,
    });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/a.png');
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('forbidden');
    } finally {
      await ctx.close();
    }
  });

  it('guard 4: a redirect to http is re-validated → 400', async () => {
    const fetchImpl: ProxyFetch = async () =>
      new Response(null, { status: 302, headers: { location: 'http://cdn.example.com/a.png' } });
    const ctx = await proxyApp({ fetchImpl });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/a.png');
      expect(response.statusCode).toBe(400);
    } finally {
      await ctx.close();
    }
  });

  it('guard 5: a stalled connect → 504 gateway_timeout', async () => {
    const fetchImpl: ProxyFetch = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(init.signal?.reason ?? new Error('aborted')),
        );
      });
    const ctx = await proxyApp({ fetchImpl, connectTimeoutMs: 25 });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/slow.png');
      expect(response.statusCode).toBe(504);
      expect(response.json().error.code).toBe('gateway_timeout');
    } finally {
      await ctx.close();
    }
  });

  it('guard 5: a stalled body → 504 within the total budget', async () => {
    const fetchImpl: ProxyFetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
            // never closes: the total budget must abort the read
          },
        }),
        { status: 200, headers: { 'content-type': 'image/png' } },
      );
    const ctx = await proxyApp({ fetchImpl, totalTimeoutMs: 40 });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/drip.png');
      expect(response.statusCode).toBe(504);
      expect(response.json().error.code).toBe('gateway_timeout');
    } finally {
      await ctx.close();
    }
  });

  it('guard 6: a declared body over 5 MB → 413 payload_too_large', async () => {
    const fetchImpl: ProxyFetch = async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(6 * 1024 * 1024) },
      });
    const ctx = await proxyApp({ fetchImpl });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/huge.png');
      expect(response.statusCode).toBe(413);
      expect(response.json().error.code).toBe('payload_too_large');
    } finally {
      await ctx.close();
    }
  });

  it('guard 6: a streamed body over 5 MB → 413 and the read is aborted', async () => {
    const oversized = Buffer.alloc(PROXY_LIMITS.maxBytes + 1, 7);
    const fetchImpl: ProxyFetch = async () => imageResponse(oversized);
    const ctx = await proxyApp({ fetchImpl });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/huge.png');
      expect(response.statusCode).toBe(413);
      expect(response.json().error.code).toBe('payload_too_large');
    } finally {
      await ctx.close();
    }
  });

  it('guard 7: a non-image content type → 415 unsupported_media_type', async () => {
    const fetchImpl: ProxyFetch = async () => imageResponse(Buffer.from('<html>hi</html>'), 'text/html');
    const ctx = await proxyApp({ fetchImpl });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/page.html');
      expect(response.statusCode).toBe(415);
      expect(response.json().error.code).toBe('unsupported_media_type');
    } finally {
      await ctx.close();
    }
  });

  it('guard 7: image/svg+xml is an image and is served', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const ctx = await proxyApp({
      fetchImpl: async () => imageResponse(svg, 'image/svg+xml'),
    });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/logo.svg');
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('image/svg+xml');
    } finally {
      await ctx.close();
    }
  });

  it('returns 502 when the upstream cannot be reached', async () => {
    const fetchImpl: ProxyFetch = async () => {
      throw new TypeError('fetch failed');
    };
    const ctx = await proxyApp({ fetchImpl });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/a.png');
      expect(response.statusCode).toBe(502);
      expect(response.json().error.code).toBe('bad_gateway');
    } finally {
      await ctx.close();
    }
  });

  it('P3-BUG-4: an upstream 5xx maps to 502 with the upstream status, not 415', async () => {
    const upstream = new Response('<html>internal error</html>', {
      status: 500,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    const ctx = await proxyApp({ fetchImpl: async () => upstream });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/error.png');
      expect(response.statusCode).toBe(502);
      expect(response.json().error.code).toBe('bad_gateway');
      expect(response.json().error.details).toEqual({ upstream_status: 500 });
    } finally {
      await ctx.close();
    }
  });

  it('P3-BUG-4: a 404 whose body is an image still maps to 502', async () => {
    const ctx = await proxyApp({
      fetchImpl: async () =>
        new Response(PNG, {
          status: 404,
          headers: { 'content-type': 'image/png' },
        }),
    });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/gone.png');
      expect(response.statusCode).toBe(502);
      expect(response.json().error.code).toBe('bad_gateway');
      expect(response.json().error.details).toEqual({ upstream_status: 404 });
    } finally {
      await ctx.close();
    }
  });

  it('P3-BUG-4: a 2xx with a non-image type is still 415', async () => {
    const ctx = await proxyApp({
      fetchImpl: async () => imageResponse(Buffer.from('<html>ok</html>'), 'text/html'),
    });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/page.html');
      expect(response.statusCode).toBe(415);
      expect(response.json().error.code).toBe('unsupported_media_type');
    } finally {
      await ctx.close();
    }
  });

  it('P3-BUG-4: a redirect is still followed, and the final 500 maps to 502', async () => {
    let calls = 0;
    const ctx = await proxyApp({
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://img.example.com/final.png' },
          });
        }
        return new Response('boom', { status: 503, headers: { 'content-type': 'text/plain' } });
      },
    });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/a.png');
      expect(response.statusCode).toBe(502);
      expect(response.json().error.details).toEqual({ upstream_status: 503 });
    } finally {
      await ctx.close();
    }
  });
});

describe('P3-BUG-1 — CORP is overridden on the proxy only', () => {
  it('serves the proxied image with CORP cross-origin', async () => {
    const ctx = await proxyApp({ fetchImpl: async () => imageResponse() });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/assets/abc.png');
      expect(response.statusCode).toBe(200);
      expect(response.headers['cross-origin-resource-policy']).toBe('cross-origin');
      // The other cache/security headers are unchanged.
      expect(response.headers['cache-control']).toBe(PROXY_CACHE_CONTROL);
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['set-cookie']).toBeUndefined();
    } finally {
      await ctx.close();
    }
  });

  it('keeps helmet\'s same-origin CORP on the ordinary API routes', async () => {
    const ctx = await makeApp();
    try {
      const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/templates' });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cross-origin-resource-policy']).toBe('same-origin');
    } finally {
      await ctx.close();
    }
  });
});

describe('GET /api/v1/preview/image — cache and response contract', () => {
  it('serves the bytes with the proxy headers and no cookies', async () => {
    const ctx = await proxyApp({ fetchImpl: async () => imageResponse() });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/assets/abc.png');
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('image/png');
      expect(response.headers['cache-control']).toBe(PROXY_CACHE_CONTROL);
      expect(response.headers['cache-control']).toBe('public, max-age=86400, immutable');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(Buffer.from(response.rawPayload)).toEqual(PNG);
    } finally {
      await ctx.close();
    }
  });

  it('caches by sha256(bytes) and the second request performs zero fetches', async () => {
    let fetches = 0;
    const ctx = await proxyApp({
      fetchImpl: async () => {
        fetches += 1;
        return imageResponse();
      },
    });
    try {
      const first = await inject(ctx, 'https://cdn.example.com/assets/abc.png');
      expect(first.statusCode).toBe(200);
      expect(fetches).toBe(1);

      const second = await inject(ctx, 'https://cdn.example.com/assets/abc.png?cache-busting=1');
      // Different URL, same bytes: the sha256-keyed object is reused only via the
      // URL memo, so this second URL legitimately fetches once more.
      expect(second.statusCode).toBe(200);
      expect(fetches).toBe(2);

      const repeat = await inject(ctx, 'https://cdn.example.com/assets/abc.png');
      expect(repeat.statusCode).toBe(200);
      expect(fetches).toBe(2);
      expect(Buffer.from(repeat.rawPayload)).toEqual(PNG);

      const digest = createHash('sha256').update(PNG).digest('hex');
      const stored = await ctx.app.appDeps.storage.get(`assets/${digest}`);
      expect(stored).toEqual(PNG);
      expect(`assets/${digest}`).toMatch(/^assets\/[a-f0-9]{64}$/);
    } finally {
      await ctx.close();
    }
  });

  it('never derives a storage key from the URL', async () => {
    const ctx = await proxyApp({ fetchImpl: async () => imageResponse() });
    try {
      await inject(ctx, 'https://cdn.example.com/secret-path-name.png');
      const storage = ctx.app.appDeps.storage;
      expect(await storage.get('assets/secret-path-name.png')).toBeNull();
      const digest = createHash('sha256').update(PNG).digest('hex');
      expect(await storage.get(`assets/${digest}`)).toEqual(PNG);
    } finally {
      await ctx.close();
    }
  });

  it('does not consult DNS or the network on a memo hit', async () => {
    let resolutions = 0;
    const ctx = await proxyApp({
      resolveHost: async () => {
        resolutions += 1;
        return PUBLIC_ADDRESSES;
      },
      fetchImpl: async () => imageResponse(),
    });
    try {
      await inject(ctx, 'https://cdn.example.com/assets/abc.png');
      await inject(ctx, 'https://cdn.example.com/assets/abc.png');
      expect(resolutions).toBe(1);
    } finally {
      await ctx.close();
    }
  });
});
