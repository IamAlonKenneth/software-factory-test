import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeApp, type TestContext } from './helpers.js';

describe('health endpoints', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await makeApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('GET /api/v1/health returns 200 with database and storage checks', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.status).toBe('ok');
    expect(body.version).toBe('1.0.0');
    expect(body.checks).toEqual({ database: 'ok', object_storage: 'ok' });
    expect(body.time).toMatch(/Z$/);
  });

  it('GET /api/v1/health/live returns 200 without dependency checks', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/health/live' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('echoes X-Request-Id on health responses', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(response.headers['x-request-id']).toMatch(/^req_/);
  });

  it('carries the security headers from @fastify/helmet (M3)', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['content-security-policy']).toBe("frame-ancestors 'none'");
    // HSTS is production-only, so the test config must not send it.
    expect(response.headers['strict-transport-security']).toBeUndefined();
  });
});
