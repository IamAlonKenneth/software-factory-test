import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import {
  createApiKey,
  makeApp,
  payload,
  publish,
  resetDb,
  type TestContext,
} from './helpers.js';

function setCookieOf(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== 'string') throw new Error('No Set-Cookie header on response');
  return first;
}

function cookiePairOf(response: { headers: Record<string, unknown> }): string {
  const pair = setCookieOf(response).split(';')[0];
  if (!pair) throw new Error('Could not extract cookie pair');
  return pair;
}

describe('admin auth — sessions, cookie flags, throttling', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await makeApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    const key = await createApiKey(ctx.db);
    const created = await publish(ctx.app, key, payload());
    expect(created.statusCode).toBe(201);
  });

  function login(password: string, remoteAddress: string) {
    return ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ password }),
    });
  }

  function patch(cookie: string) {
    return ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/templates/welcome-email',
      headers: { 'content-type': 'application/json', cookie },
      payload: JSON.stringify({ status: 'active' }),
    });
  }

  it('revokes the server-side session on logout (M1)', async () => {
    const loginResponse = await login(process.env.ADMIN_PASSWORD ?? '', '198.51.100.10');
    expect(loginResponse.statusCode).toBe(200);
    const cookie = cookiePairOf(loginResponse);

    const beforeLogout = await patch(cookie);
    expect(beforeLogout.statusCode).toBe(200);

    const logout = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie },
    });
    expect(logout.statusCode).toBe(200);

    const sessions = await ctx.db.query<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM admin_session',
    );
    expect(sessions.rows).toHaveLength(1);
    expect(sessions.rows[0]?.revoked_at).not.toBeNull();

    const replay = await patch(cookie);
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe('unauthenticated');
  });

  it('issues a dev cookie without Secure and without the __Host- prefix (M2)', async () => {
    const response = await login(process.env.ADMIN_PASSWORD ?? '', '198.51.100.11');
    expect(response.statusCode).toBe(200);
    const header = setCookieOf(response);
    expect(header).toMatch(/^tg_admin=/);
    expect(header).toMatch(/Path=\//i);
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=Lax/i);
    expect(header).not.toMatch(/;\s*Secure/i);
  });

  it('issues a __Host- Secure cookie and HSTS in production (M2)', async () => {
    const prodApp: FastifyInstance = buildApp({
      db: ctx.db,
      config: { ...ctx.config, isProduction: true },
      logger: false,
    });
    await prodApp.ready();
    try {
      const response = await prodApp.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        remoteAddress: '198.51.100.12',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ password: process.env.ADMIN_PASSWORD ?? '' }),
      });
      expect(response.statusCode).toBe(200);
      const header = setCookieOf(response);
      expect(header).toMatch(/^__Host-tg_admin=/);
      expect(header).toMatch(/;\s*Secure/i);
      expect(header).toMatch(/Path=\//i);
      expect(header).toMatch(/HttpOnly/i);
      expect(header).toMatch(/SameSite=Lax/i);
      expect(response.headers['strict-transport-security']).toBeDefined();
    } finally {
      await prodApp.close();
    }
  });

  it('returns 429 on the sixth failed login from one IP (H2)', async () => {
    const ip = '203.0.113.7';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await login('definitely-wrong-password', ip);
      expect(response.statusCode).toBe(401);
    }
    const blocked = await login('definitely-wrong-password', ip);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('rate_limited');
    expect(blocked.headers['x-ratelimit-remaining']).toBe('0');
  });

  it('lets a correct password through before the limit and resets the window (H2)', async () => {
    const ip = '203.0.113.8';
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await login('definitely-wrong-password', ip);
      expect(response.statusCode).toBe(401);
    }
    const success = await login(process.env.ADMIN_PASSWORD ?? '', ip);
    expect(success.statusCode).toBe(200);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await login('definitely-wrong-password', ip);
      expect(response.statusCode).toBe(401);
    }
    const blocked = await login('definitely-wrong-password', ip);
    expect(blocked.statusCode).toBe(429);
  });

  it('does not let one IP burn another IP\'s budget', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await login('definitely-wrong-password', '203.0.113.20');
    }
    const blocked = await login('definitely-wrong-password', '203.0.113.20');
    expect(blocked.statusCode).toBe(429);

    const other = await login(process.env.ADMIN_PASSWORD ?? '', '203.0.113.21');
    expect(other.statusCode).toBe(200);
  });
});
