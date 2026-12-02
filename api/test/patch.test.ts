import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createApiKey,
  loginAdmin,
  makeApp,
  payload,
  publish,
  resetDb,
  type TestContext,
} from './helpers.js';

describe('PATCH /api/v1/templates/{slug} — curation', () => {
  let ctx: TestContext;
  let apiKey: string;
  let adminCookie: string;

  beforeAll(async () => {
    ctx = await makeApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    apiKey = await createApiKey(ctx.db);
    const created = await publish(ctx.app, apiKey, payload());
    expect(created.statusCode).toBe(201);
    adminCookie = await loginAdmin(ctx.app);
  });

  function patch(body: unknown, headers: Record<string, string> = {}) {
    return ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/templates/welcome-email',
      headers: { 'content-type': 'application/json', ...headers },
      payload: JSON.stringify(body),
    });
  }

  it('updates metadata and status with an admin session and writes an audit row', async () => {
    const response = await patch(
      {
        name: 'Welcome Email (2026 refresh)',
        description: 'Updated hero copy for Q1.',
        category: 'onboarding',
        tags: ['onboarding', 'signup', 'q1-2026'],
        status: 'active',
      },
      { cookie: adminCookie },
    );
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      slug: 'welcome-email',
      name: 'Welcome Email (2026 refresh)',
      description: 'Updated hero copy for Q1.',
      category: 'onboarding',
      tags: ['onboarding', 'signup', 'q1-2026'],
      status: 'active',
    });
    expect(body.current_version.version).toBe(1);

    const audit = await ctx.db.query<{ action: string; target: string }>(
      'SELECT action, target FROM audit_log',
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({ action: 'template.updated', target: 'welcome-email' });
  });

  it('rewrites search_tsv so renamed templates are searchable by the new name', async () => {
    await patch({ name: 'Renamed Beacon' }, { cookie: adminCookie });
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/templates?q=beacon',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().page.total).toBe(1);
    expect(response.json().data[0].name).toBe('Renamed Beacon');
  });

  it('returns 401 unauthenticated without a session', async () => {
    const response = await patch({ status: 'active' });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('unauthenticated');
  });

  it('returns 403 forbidden when an agent API key is presented without an admin session', async () => {
    const response = await patch({ status: 'active' }, { 'x-api-key': apiKey });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('forbidden');
  });

  it('rejects html edits with 400 invalid_request', async () => {
    const response = await patch({ html: '<html><body>changed</body></html>' }, { cookie: adminCookie });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
    expect(response.json().error.details).toMatchObject({ field: 'html' });
  });

  it('rejects slug edits with 400 invalid_request', async () => {
    const response = await patch({ slug: 'new-slug' }, { cookie: adminCookie });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
    expect(response.json().error.details).toMatchObject({ field: 'slug' });
  });

  it('rejects unknown fields and invalid statuses with 400 invalid_request', async () => {
    const unknown = await patch({ nope: true }, { cookie: adminCookie });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().error.code).toBe('invalid_request');

    const badStatus = await patch({ status: 'published' }, { cookie: adminCookie });
    expect(badStatus.statusCode).toBe(400);
    expect(badStatus.json().error.code).toBe('invalid_request');
  });

  it('returns 404 not_found when the slug does not exist', async () => {
    const response = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/templates/missing-template',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      payload: JSON.stringify({ status: 'active' }),
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('not_found');
  });

  it('rejects a bad admin password at login', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ password: 'wrong-password' }),
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('unauthenticated');
  });

  it('mints an agent key once under an admin session', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/keys',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      payload: JSON.stringify({ source_agent: 'design-agent' }),
    });
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.source_agent).toBe('design-agent');
    expect(body.api_key).toMatch(/^tg_[A-Za-z0-9_-]{43}$/);
    expect(body.key_prefix).toBe(body.api_key.slice(3, 11));
  });
});
