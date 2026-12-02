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

describe('admin API keys — list and revoke (M5)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await makeApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  async function mint(cookie: string, sourceAgent = 'copy-agent') {
    return ctx.app.inject({
      method: 'POST',
      url: '/api/v1/keys',
      headers: { 'content-type': 'application/json', cookie },
      payload: JSON.stringify({ source_agent: sourceAgent }),
    });
  }

  async function counts() {
    const { rows } = await ctx.db.query<{
      templates: number;
      versions: number;
      events: number;
    }>(
      `SELECT (SELECT COUNT(*)::int FROM email_template) AS templates,
              (SELECT COUNT(*)::int FROM template_version) AS versions,
              (SELECT COUNT(*)::int FROM ingest_event) AS events`,
    );
    return rows[0];
  }

  it('mint → publish 201 → revoke 204 → publish 401 invalid_api_key, no write', async () => {
    const cookie = await loginAdmin(ctx.app);
    const minted = await mint(cookie);
    expect(minted.statusCode).toBe(201);
    const created = minted.json();
    expect(created.api_key).toMatch(/^tg_[A-Za-z0-9_-]{43}$/);
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);

    const first = await publish(ctx.app, created.api_key, payload());
    expect(first.statusCode).toBe(201);

    const before = await counts();
    expect(before).toEqual({ templates: 1, versions: 1, events: 1 });

    const revoke = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/keys/${created.id}`,
      headers: { cookie },
    });
    expect(revoke.statusCode).toBe(204);
    expect(revoke.body).toBe('');

    const stored = await ctx.db.query<{ status: string; revoked_at: Date | null }>(
      'SELECT status, revoked_at FROM api_key WHERE id = $1',
      [created.id],
    );
    expect(stored.rows[0]?.status).toBe('revoked');
    expect(stored.rows[0]?.revoked_at).not.toBeNull();

    const audit = await ctx.db.query<{ actor: string; action: string; target: string }>(
      `SELECT actor, action, target FROM audit_log
        WHERE action = 'api_key.revoked'`,
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      actor: 'admin',
      action: 'api_key.revoked',
      target: created.key_prefix,
    });

    const blocked = await publish(ctx.app, created.api_key, payload({ slug: 'second-email' }));
    expect(blocked.statusCode).toBe(401);
    expect(blocked.json().error.code).toBe('invalid_api_key');
    expect(await counts()).toEqual(before);

    // Idempotent: the retry is still 204 and does not append a second audit row.
    const again = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/keys/${created.id}`,
      headers: { cookie },
    });
    expect(again.statusCode).toBe(204);
    const auditAfter = await ctx.db.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM audit_log WHERE action = 'api_key.revoked'`,
    );
    expect(auditAfter.rows[0]?.count).toBe(1);
  });

  it('requires an admin session for list and revoke', async () => {
    const key = await createApiKey(ctx.db);
    const id = '11111111-1111-4111-8111-111111111111';

    const list = await ctx.app.inject({ method: 'GET', url: '/api/v1/keys' });
    expect(list.statusCode).toBe(401);
    expect(list.json().error.code).toBe('unauthenticated');

    const revoke = await ctx.app.inject({ method: 'DELETE', url: `/api/v1/keys/${id}` });
    expect(revoke.statusCode).toBe(401);
    expect(revoke.json().error.code).toBe('unauthenticated');

    // An agent key is authenticated but not an admin session.
    const agentList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/keys',
      headers: { 'x-api-key': key },
    });
    expect(agentList.statusCode).toBe(403);
    expect(agentList.json().error.code).toBe('forbidden');
  });

  it('returns 404 for an unknown or malformed key id', async () => {
    const cookie = await loginAdmin(ctx.app);
    const unknown = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/keys/00000000-0000-4000-8000-000000000000',
      headers: { cookie },
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe('not_found');

    const malformed = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/keys/not-a-uuid',
      headers: { cookie },
    });
    expect(malformed.statusCode).toBe(404);
    expect(malformed.json().error.code).toBe('not_found');
  });

  it('lists keys without ever exposing the hash or the raw key', async () => {
    const cookie = await loginAdmin(ctx.app);
    const first = (await mint(cookie, 'copy-agent')).json();
    const second = (await mint(cookie, 'design-agent')).json();

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/keys',
      headers: { cookie },
    });
    expect(list.statusCode).toBe(200);
    const body = list.json();
    expect(body.data).toHaveLength(2);

    const agents = body.data.map((row: { source_agent: string }) => row.source_agent).sort();
    expect(agents).toEqual(['copy-agent', 'design-agent']);

    for (const row of body.data) {
      expect(Object.keys(row).sort()).toEqual(
        [
          'created_at',
          'id',
          'key_prefix',
          'last_used_at',
          'source_agent',
          'status',
        ].sort(),
      );
      expect(row.status).toBe('active');
      expect(row.created_at).toMatch(/Z$/);
    }

    const raw = list.body;
    expect(raw).not.toContain('key_hash');
    expect(raw).not.toContain(first.api_key);
    expect(raw).not.toContain(second.api_key);
    expect(raw).not.toContain('api_key"');
  });
});
