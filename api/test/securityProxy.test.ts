import { afterAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { AddressInfo } from 'node:net';
import {
  PROXY_PATH,
  ProxyMemo,
  type ProxyFetch,
  type ProxyRouteOptions,
} from '../src/proxy.js';
import { ASSET_CSP, SVG_CONTENT_DISPOSITION } from '../src/assetHeaders.js';
import { createPinnedLookup, pinnedFetch, type PinnedAddress } from '../src/pinnedFetch.js';
import { makeApp, type TestContext } from './helpers.js';

/**
 * Regression suite for the Phase-3 security audit (H1, H2, M1). Each test is
 * written to fail against the audited commit.
 */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const OTHER_PNG = Buffer.concat([PNG, Buffer.from([0])]);
const HOSTILE_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>document.title="pwn"</script></svg>',
);
const PUBLIC_ADDRESSES = ['93.184.216.34'];

const servers: Server[] = [];

afterAll(async () => {
  for (const server of servers) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function proxyApp(options: ProxyRouteOptions = {}): Promise<TestContext> {
  return makeApp({ proxy: { resolveHost: async () => PUBLIC_ADDRESSES, ...options } });
}

function imageResponse(body: Buffer = PNG, contentType = 'image/png'): Response {
  return new Response(new Uint8Array(body), { status: 200, headers: { 'content-type': contentType } });
}

function inject(ctx: TestContext, target: string, remoteAddress = '203.0.113.50') {
  return ctx.app.inject({
    method: 'GET',
    url: `${PROXY_PATH}?u=${encodeURIComponent(target)}`,
    remoteAddress,
  });
}

/** A real HTTP origin on loopback; used as the attacker's "internal" service. */
async function loopbackOrigin(
  body: string,
  contentType = 'image/png',
): Promise<{ port: number; hits: () => number; hosts: string[] }> {
  let hits = 0;
  const hosts: string[] = [];
  const server = createServer((request, response) => {
    hits += 1;
    hosts.push(request.headers.host ?? '');
    response.writeHead(200, { 'content-type': contentType });
    response.end(body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { port, hits: () => hits, hosts };
}

// ---------------------------------------------------------------------------
// H1 — a proxied asset can never execute script as a document
// ---------------------------------------------------------------------------

describe('H1 — proxied assets are sandboxed and SVG is forced to download', () => {
  it('sends the sandbox CSP on every proxied image and keeps nosniff + CORP', async () => {
    const ctx = await proxyApp({ fetchImpl: async () => imageResponse() });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/a.png');
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-security-policy']).toBe(ASSET_CSP);
      expect(response.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['cross-origin-resource-policy']).toBe('cross-origin');
      // Inert for <img> consumers: no download prompt for a normal image.
      expect(response.headers['content-disposition']).toBeUndefined();
    } finally {
      await ctx.close();
    }
  });

  it('forces image/svg+xml to download instead of rendering as a document', async () => {
    const ctx = await proxyApp({
      fetchImpl: async () => imageResponse(HOSTILE_SVG, 'image/svg+xml'),
    });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/evil.svg');
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('image/svg+xml');
      expect(response.headers['content-security-policy']).toBe(ASSET_CSP);
      expect(response.headers['content-disposition']).toBe(SVG_CONTENT_DISPOSITION);
      expect(response.headers['content-disposition']).toBe('attachment; filename="image.svg"');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
    } finally {
      await ctx.close();
    }
  });

  it('matches the SVG media type case-insensitively and with parameters', async () => {
    const ctx = await proxyApp({
      fetchImpl: async () => imageResponse(HOSTILE_SVG, 'IMAGE/SVG+XML; charset=utf-8'),
    });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/evil.svg');
      expect(response.headers['content-disposition']).toBe(SVG_CONTENT_DISPOSITION);
    } finally {
      await ctx.close();
    }
  });

  it('keeps the API-wide frame-ancestors CSP on ordinary JSON routes', async () => {
    const ctx = await proxyApp({ fetchImpl: async () => imageResponse() });
    try {
      const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/templates' });
      expect(response.headers['content-security-policy']).toBe("frame-ancestors 'none'");
    } finally {
      await ctx.close();
    }
  });
});

// ---------------------------------------------------------------------------
// H2 — resolve once, then pin the validated address into the connection
// ---------------------------------------------------------------------------

describe('H2 — the pinned lookup never resolves a name', () => {
  function lookupWith(
    pinned: PinnedAddress[],
    hostname: string,
    options: { all?: boolean } = {},
  ): Promise<{ address?: string; family?: number; error?: NodeJS.ErrnoException }> {
    const lookup = createPinnedLookup(pinned);
    return new Promise((resolve) => {
      lookup(hostname, options, (error, address, family) => {
        resolve({ address: address as string | undefined, family, error: error ?? undefined });
      });
    });
  }

  it('answers with the validated IP for any hostname (a hostile resolution is unused)', async () => {
    const pinned: PinnedAddress[] = [{ address: '93.184.216.34', family: 4 }];
    const answer = await lookupWith(pinned, 'rebind.test');
    expect(answer.error).toBeUndefined();
    expect(answer.address).toBe('93.184.216.34');
    expect(answer.family).toBe(4);
    // The hook is never given a chance to ask DNS: the name is not even parsed.
    const all = await lookupWith(pinned, 'rebind.test', { all: true });
    expect(all.address).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('fails closed when nothing was validated instead of falling back to DNS', async () => {
    const answer = await lookupWith([], 'rebind.test');
    expect(answer.address).toBeUndefined();
    expect(answer.error?.code).toBe('EAI_NONAME');
  });

  it('connects to the pinned IP while preserving the Host header (no DNS at all)', async () => {
    const origin = await loopbackOrigin('PINNED-OK');
    // `rebind.invalid` is guaranteed not to resolve, so a successful response
    // proves the socket dialled the pinned 127.0.0.1 and performed no lookup.
    const { port } = origin;
    const response = await pinnedFetch(`http://rebind.invalid:${port}/x.png`, {}, [
      { address: '127.0.0.1', family: 4 },
    ]);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('PINNED-OK');
    expect(origin.hosts).toEqual([`rebind.invalid:${port}`]);

    // Control: the same name is unresolvable for a plain fetch.
    await expect(fetch(`http://rebind.invalid:${port}/x.png`)).rejects.toThrow();
  });
});

describe('H2 — the proxy hands the fetch layer an IP, per hop', () => {
  it('passes the validated address (not the hostname) to the fetch', async () => {
    const seen: Array<readonly PinnedAddress[] | undefined> = [];
    const fetchImpl: ProxyFetch = async (_url, _init, pinned) => {
      seen.push(pinned);
      return imageResponse();
    };
    const ctx = await proxyApp({ fetchImpl });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/a.png');
      expect(response.statusCode).toBe(200);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toEqual([{ address: '93.184.216.34', family: 4 }]);
      expect(JSON.stringify(seen[0])).not.toContain('cdn.example.com');
    } finally {
      await ctx.close();
    }
  });

  it('never falls back to a name-resolving global fetch', async () => {
    // The audited bug: the guard resolved, then fetch() resolved *again*. The
    // production hop must not touch global fetch (which resolves names) at all.
    const globalFetch = vi.fn(() => Promise.reject(new Error('global fetch must not be used')));
    vi.stubGlobal('fetch', globalFetch);
    try {
      const ctx = await makeApp({
        proxy: {
          resolveHost: async () => ['203.0.113.10'],
          connectTimeoutMs: 250,
          totalTimeoutMs: 600,
        },
      });
      try {
        const response = await inject(ctx, 'https://rebind.invalid/a.png');
        expect([502, 504]).toContain(response.statusCode);
        expect(globalFetch).not.toHaveBeenCalled();
      } finally {
        await ctx.close();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('re-resolves and re-pins each redirect hop', async () => {
    const seen: Array<readonly PinnedAddress[] | undefined> = [];
    const fetchImpl: ProxyFetch = async (url, _init, pinned) => {
      seen.push(pinned);
      if (seen.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://img.example.com/final.png' },
        });
      }
      return imageResponse();
    };
    const ctx = await proxyApp({
      fetchImpl,
      resolveHost: async (hostname) =>
        hostname === 'img.example.com' ? ['198.51.100.7'] : PUBLIC_ADDRESSES,
    });
    try {
      const response = await inject(ctx, 'https://cdn.example.com/a.png');
      expect(response.statusCode).toBe(200);
      expect(seen).toEqual([
        [{ address: '93.184.216.34', family: 4 }],
        [{ address: '198.51.100.7', family: 4 }],
      ]);
    } finally {
      await ctx.close();
    }
  });
});

describe('H2 — rebinding harness: the private origin is never reached', () => {
  it('refuses a host whose second resolution would land on loopback', async () => {
    // The attacker's "internal" service: real bytes on loopback.
    const origin = await loopbackOrigin('INTERNAL-SECRET-IMAGE-BYTES');
    // Demonstrate the harness is valid: those bytes *are* reachable by IP.
    const direct = await fetch(`http://127.0.0.1:${origin.port}/secret.png`);
    expect(await direct.text()).toBe('INTERNAL-SECRET-IMAGE-BYTES');
    const hitsBeforeProxy = origin.hits();

    let resolveCalls = 0;
    const ctx = await makeApp({
      proxy: {
        // First (and only) resolution answers with a public address.
        resolveHost: async () => {
          resolveCalls += 1;
          return ['203.0.113.10'];
        },
        allowInsecure: true,
        connectTimeoutMs: 400,
        totalTimeoutMs: 900,
      },
    });
    try {
      const response = await inject(ctx, `http://rebind.invalid:${origin.port}/secret.png`);
      // Pinned to 203.0.113.10, so the loopback origin is never contacted.
      expect([502, 504]).toContain(response.statusCode);
      expect(response.body).not.toContain('INTERNAL-SECRET-IMAGE-BYTES');
      expect(origin.hits()).toBe(hitsBeforeProxy);
      expect(resolveCalls).toBe(1);
    } finally {
      await ctx.close();
    }
  });
});

// ---------------------------------------------------------------------------
// M1 — proxy limits
// ---------------------------------------------------------------------------

describe('M1 — per-IP rate limit', () => {
  it('trips at the configured count with a 429 envelope', async () => {
    let fetches = 0;
    const ctx = await proxyApp({
      rateLimitPerMinute: 2,
      fetchImpl: async () => {
        fetches += 1;
        return imageResponse();
      },
    });
    try {
      expect((await inject(ctx, 'https://cdn.example.com/one.png')).statusCode).toBe(200);
      expect((await inject(ctx, 'https://cdn.example.com/two.png')).statusCode).toBe(200);
      const blocked = await inject(ctx, 'https://cdn.example.com/three.png');
      expect(blocked.statusCode).toBe(429);
      expect(blocked.json().error.code).toBe('rate_limited');
      expect(blocked.headers['x-ratelimit-remaining']).toBe('0');
      expect(fetches).toBe(2);
    } finally {
      await ctx.close();
    }
  });

  it('keys the bucket per client IP', async () => {
    const ctx = await proxyApp({
      rateLimitPerMinute: 1,
      fetchImpl: async () => imageResponse(),
    });
    try {
      await inject(ctx, 'https://cdn.example.com/a.png', '203.0.113.1');
      expect((await inject(ctx, 'https://cdn.example.com/b.png', '203.0.113.1')).statusCode).toBe(429);
      expect((await inject(ctx, 'https://cdn.example.com/c.png', '203.0.113.2')).statusCode).toBe(200);
    } finally {
      await ctx.close();
    }
  });
});

describe('M1 — bounded URL→hash memo (LRU + TTL)', () => {
  it('never grows past its entry cap and evicts the least recently used URL', async () => {
    const memo = new ProxyMemo(2, 60_000);
    const requested: string[] = [];
    const fetchImpl: ProxyFetch = async (url) => {
      requested.push(url);
      return imageResponse(Buffer.concat([PNG, Buffer.from([requested.length])]));
    };
    const ctx = await proxyApp({ memo, fetchImpl });
    try {
      await inject(ctx, 'https://cdn.example.com/1.png');
      await inject(ctx, 'https://cdn.example.com/2.png');
      await inject(ctx, 'https://cdn.example.com/3.png');
      expect(memo.size).toBe(2);

      // 1 was evicted: asking again performs a fourth fetch, still capped at 2.
      await inject(ctx, 'https://cdn.example.com/1.png');
      expect(requested).toHaveLength(4);
      expect(memo.size).toBe(2);
    } finally {
      await ctx.close();
    }
  });

  it('expires entries after the TTL', () => {
    const memo = new ProxyMemo(10, 1000);
    memo.set('https://cdn.example.com/a.png', { key: 'assets/a', contentType: 'image/png' }, 1_000);
    expect(memo.get('https://cdn.example.com/a.png', 1_500)).toBeDefined();
    expect(memo.get('https://cdn.example.com/a.png', 2_100)).toBeUndefined();
    expect(memo.size).toBe(0);
  });

  it('keeps the recency order on hits', () => {
    const memo = new ProxyMemo(2, 60_000);
    memo.set('a', { key: 'k', contentType: 'image/png' }, 0);
    memo.set('b', { key: 'k', contentType: 'image/png' }, 0);
    memo.get('a', 1); // a is now the freshest
    memo.set('c', { key: 'k', contentType: 'image/png' }, 1);
    expect(memo.get('a', 2)).toBeDefined();
    expect(memo.get('b', 2)).toBeUndefined();
    expect(memo.size).toBe(2);
  });
});

describe('M1 — in-flight concurrency cap', () => {
  it('answers 503 immediately when saturated, without a fetch or a cache write', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => {
      started = resolve;
    });
    let fetches = 0;
    const ctx = await proxyApp({
      maxConcurrency: 1,
      fetchImpl: async () => {
        fetches += 1;
        started();
        await gate;
        return imageResponse();
      },
    });
    try {
      const first = inject(ctx, 'https://cdn.example.com/slow.png');
      await inFlight;

      const startedAt = Date.now();
      const saturated = await inject(ctx, 'https://cdn.example.com/other.png');
      expect(saturated.statusCode).toBe(503);
      expect(saturated.json().error.code).toBe('service_unavailable');
      expect(Date.now() - startedAt).toBeLessThan(1000);
      expect(fetches).toBe(1);

      release();
      const completed = await first;
      expect(completed.statusCode).toBe(200);
    } finally {
      release();
      await ctx.close();
    }
  });
});

describe('M1 — cache writes per minute', () => {
  it('stops writing new objects once the write budget is spent, but still serves', async () => {
    const { createHash } = await import('node:crypto');
    const second = Buffer.concat([PNG, Buffer.from([9])]);
    let call = 0;
    const ctx = await proxyApp({
      cacheWritesPerMinute: 1,
      fetchImpl: async () => {
        call += 1;
        return imageResponse(call === 1 ? PNG : second);
      },
    });
    try {
      expect((await inject(ctx, 'https://cdn.example.com/a.png')).statusCode).toBe(200);
      expect((await inject(ctx, 'https://cdn.example.com/b.png')).statusCode).toBe(200);

      const firstKey = `assets/${createHash('sha256').update(PNG).digest('hex')}`;
      const secondKey = `assets/${createHash('sha256').update(second).digest('hex')}`;
      expect(await ctx.app.appDeps.storage.get(firstKey)).toEqual(PNG);
      expect(await ctx.app.appDeps.storage.get(secondKey)).toBeNull();
    } finally {
      await ctx.close();
    }
  });
});
