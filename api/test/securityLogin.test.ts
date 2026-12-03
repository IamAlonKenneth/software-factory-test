import { afterAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sha256Hex } from '../src/auth.js';
import { clientAddress, forwardedClientAddress } from '../src/clientAddress.js';
import { loadConfig } from '../src/app.js';
import { makeApp, resetDb, type MakeAppOptions, type TestContext } from './helpers.js';

/**
 * M2 regression suite — the login throttle used to key on the socket peer, which
 * behind Caddy is always the proxy: one attacker could lock the admin out for 15
 * minutes. TRUST_PROXY opts into the proxy-supplied client address, and a global
 * ceiling bounds distributed guessing without locking a single operator out.
 */

const ADMIN = process.env.ADMIN_PASSWORD ?? '';
const PROXY_PEER = '10.0.0.2';

function login(
  app: FastifyInstance,
  password: string,
  options: { forwardedFor?: string; remoteAddress?: string } = {},
) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.forwardedFor) headers['x-forwarded-for'] = options.forwardedFor;
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress: options.remoteAddress ?? PROXY_PEER,
    headers,
    payload: JSON.stringify({ password }),
  });
}

describe('clientAddress — right-most untrusted hop, spoofing is opt-in', () => {
  it('takes the right-most X-Forwarded-For hop (the address Caddy observed)', () => {
    expect(forwardedClientAddress('1.2.3.4')).toBe('1.2.3.4');
    expect(forwardedClientAddress('6.6.6.6, 198.51.100.9')).toBe('198.51.100.9');
    expect(forwardedClientAddress('6.6.6.6, 198.51.100.9, 203.0.113.4')).toBe('203.0.113.4');
    expect(forwardedClientAddress('[2001:db8::1]')).toBe('2001:db8::1');
  });

  it('ignores junk so the limiter can never be escaped by a malformed header', () => {
    expect(forwardedClientAddress(undefined)).toBeNull();
    expect(forwardedClientAddress('')).toBeNull();
    expect(forwardedClientAddress('not-an-ip')).toBeNull();
    expect(forwardedClientAddress('1.2.3.4, <script>')).toBeNull();
  });

  it('uses the socket peer when TRUST_PROXY is false, whatever the header says', () => {
    expect(
      clientAddress({
        forwardedFor: '198.51.100.9',
        socketAddress: PROXY_PEER,
        trustProxy: false,
      }),
    ).toBe(PROXY_PEER);
  });

  it('uses the forwarded client when TRUST_PROXY is true, falling back to the peer', () => {
    expect(
      clientAddress({
        forwardedFor: '198.51.100.9',
        socketAddress: PROXY_PEER,
        trustProxy: true,
      }),
    ).toBe('198.51.100.9');
    expect(
      clientAddress({ forwardedFor: undefined, socketAddress: PROXY_PEER, trustProxy: true }),
    ).toBe(PROXY_PEER);
  });

  it('defaults TRUST_PROXY to false', () => {
    const config = loadConfig({
      ADMIN_PASSWORD: 'test-admin-password',
      SESSION_SECRET: 'test-session-secret-not-for-production',
    });
    expect(config.trustProxy).toBe(false);
    expect(config.loginGlobalLimit).toBe(50);
  });
});

describe('M2 — login buckets behind the proxy', () => {
  const apps: TestContext[] = [];
  afterAll(async () => {
    for (const app of apps) await app.close();
  });

  async function appWith(config: MakeAppOptions['config'] = {}): Promise<TestContext> {
    const ctx = await makeApp({ config });
    apps.push(ctx);
    await resetDb(ctx.db);
    return ctx;
  }

  it('TRUST_PROXY=true gives two spoofed XFF values independent buckets', async () => {
    const ctx = await appWith({ trustProxy: true, loginGlobalLimit: 50 });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await login(ctx.app, 'wrong-password', { forwardedFor: '198.51.100.1' });
      expect(response.statusCode).toBe(401);
    }
    const blocked = await login(ctx.app, 'wrong-password', { forwardedFor: '198.51.100.1' });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('rate_limited');

    // A different client sits behind the same proxy and still has its own budget.
    const other = await login(ctx.app, 'wrong-password', { forwardedFor: '203.0.113.5' });
    expect(other.statusCode).toBe(401);

    // The admin (also a distinct client) can still log in.
    const admin = await login(ctx.app, ADMIN, { forwardedFor: '203.0.113.5' });
    expect(admin.statusCode).toBe(200);
  });

  it('still applies a global ceiling across many spoofed clients', async () => {
    const ctx = await appWith({ trustProxy: true, loginGlobalLimit: 3 });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await login(ctx.app, 'wrong-password', {
        forwardedFor: `198.51.100.${100 + attempt}`,
      });
      expect(response.statusCode).toBe(401);
    }
    // A brand-new client is refused by the global ceiling, not by its own bucket.
    const tripped = await login(ctx.app, 'wrong-password', { forwardedFor: '203.0.113.99' });
    expect(tripped.statusCode).toBe(429);
    expect(tripped.json().error.code).toBe('rate_limited');
    expect(await ctx.app.appDeps.loginLimiter.count('login:203.0.113.99')).toBe(0);
  });

  it('TRUST_PROXY=false ignores a spoofed header and shares one bucket', async () => {
    const ctx = await appWith({ trustProxy: false, loginGlobalLimit: 50 });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await login(ctx.app, 'wrong-password', {
        // A fresh spoofed address on every attempt must not buy a new bucket.
        forwardedFor: `198.51.100.${10 + attempt}`,
      });
      expect(response.statusCode).toBe(401);
    }
    const blocked = await login(ctx.app, 'wrong-password', { forwardedFor: '203.0.113.77' });
    expect(blocked.statusCode).toBe(429);
  });

  it('records the real client, not the proxy, in admin_session.ip_hash', async () => {
    const ctx = await appWith({ trustProxy: true });
    const response = await login(ctx.app, ADMIN, { forwardedFor: '203.0.113.77' });
    expect(response.statusCode).toBe(200);

    const rows = await ctx.db.query<{ ip_hash: string }>('SELECT ip_hash FROM admin_session');
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.ip_hash).toBe(sha256Hex('203.0.113.77'));
    expect(rows.rows[0]?.ip_hash).not.toBe(sha256Hex(PROXY_PEER));
  });
});
