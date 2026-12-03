import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createApiKey,
  makeApp,
  payload,
  publish,
  resetDb,
  type TestContext,
} from './helpers.js';

describe('POST /api/v1/templates — ingest', () => {
  let ctx: TestContext;
  let apiKey: string;

  beforeAll(async () => {
    ctx = await makeApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    apiKey = await createApiKey(ctx.db, 'copy-agent');
  });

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

  it('creates a template and version 1, with an ingest event', async () => {
    const response = await publish(ctx.app, apiKey, payload({ tags: ['big'] }));
    // Same payload shape is reused below; restore real tags for this assertion.
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body).toMatchObject({
      slug: 'welcome-email',
      version: 1,
      status: 'draft',
      replayed: false,
      thumbnail_url: null,
    });
    expect(body.template_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(body.content_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(await counts()).toEqual({ templates: 1, versions: 1, events: 1 });

    const event = await ctx.db.query<{ outcome: string; payload_bytes: number }>(
      'SELECT outcome, payload_bytes FROM ingest_event',
    );
    expect(event.rows[0]?.outcome).toBe('created_version');
    expect(event.rows[0]?.payload_bytes).toBeGreaterThan(0);

    const detail = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/templates/welcome-email',
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().current_version.version).toBe(1);
  });

  it('returns the web page URL, not a /media storage path (P3-BUG-5)', async () => {
    const response = await publish(ctx.app, apiKey, payload());
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.url).toBe('http://127.0.0.1:5173/t/welcome-email');
    expect(body.url).not.toContain('/media');
  });

  it('keeps thumbnail_url on PUBLIC_BASE_URL, separate from the page URL (P3-BUG-5)', async () => {
    const idempotencyKey = randomUUID();
    const first = await publish(ctx.app, apiKey, payload(), idempotencyKey);
    expect(first.statusCode).toBe(201);
    const templateId = first.json().template_id as string;
    const thumbnail = `${ctx.config.publicBaseUrl}/templates/${templateId}/versions/1/thumbnail.webp`;
    await ctx.db.query(
      'UPDATE template_version SET thumbnail_url = $1 WHERE template_id = $2 AND version = 1',
      [thumbnail, templateId],
    );

    const replay = await publish(ctx.app, apiKey, payload(), idempotencyKey);
    expect(replay.statusCode).toBe(200);
    const body = replay.json();
    expect(body.url).toBe('http://127.0.0.1:5173/t/welcome-email');
    expect(body.thumbnail_url).toBe(thumbnail);
    expect((body.thumbnail_url as string).startsWith(ctx.config.publicBaseUrl)).toBe(true);
  });

  it('replays the same Idempotency-Key with 200 and writes no new rows', async () => {
    const idempotencyKey = randomUUID();
    const first = await publish(ctx.app, apiKey, payload(), idempotencyKey);
    expect(first.statusCode).toBe(201);

    const replay = await publish(ctx.app, apiKey, payload(), idempotencyKey);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({
      template_id: first.json().template_id,
      version: 1,
      replayed: true,
    });
    expect(await counts()).toEqual({ templates: 1, versions: 1, events: 1 });
  });

  it('replays the original result when a key is reused for different content', async () => {
    const idempotencyKey = randomUUID();
    const first = await publish(ctx.app, apiKey, payload(), idempotencyKey);
    const second = await publish(
      ctx.app,
      apiKey,
      payload({ html: '<html><body>Completely different</body></html>' }),
      idempotencyKey,
    );
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({
      version: 1,
      replayed: true,
      content_hash: first.json().content_hash,
    });
    expect(await counts()).toEqual({ templates: 1, versions: 1, events: 1 });
  });

  it('creates version 2 for new content on the same slug and flips current_version', async () => {
    const first = await publish(ctx.app, apiKey, payload());
    expect(first.statusCode).toBe(201);

    const second = await publish(
      ctx.app,
      apiKey,
      payload({
        html: '<html><body><h1>Welcome again, {{firstName}}</h1></body></html>',
      }),
    );
    expect(second.statusCode).toBe(201);
    expect(second.json()).toMatchObject({ version: 2, replayed: false });
    expect(await counts()).toEqual({ templates: 1, versions: 2, events: 2 });

    const versions = await ctx.db.query<{ id: string; version: number }>(
      `SELECT v.id, v.version FROM template_version v
        JOIN email_template t ON t.id = v.template_id
       WHERE t.slug = 'welcome-email' ORDER BY v.version`,
    );
    expect(versions.rows.map((row) => row.version)).toEqual([1, 2]);

    const template = await ctx.db.query<{ current_version_id: string }>(
      `SELECT current_version_id FROM email_template WHERE slug = 'welcome-email'`,
    );
    expect(template.rows[0]?.current_version_id).toBe(versions.rows[1]?.id);
  });

  it('deduplicates identical content published under a new key (200, no new version)', async () => {
    await publish(ctx.app, apiKey, payload());
    const duplicate = await publish(ctx.app, apiKey, payload());

    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json()).toMatchObject({ version: 1, replayed: false });
    expect(await counts()).toEqual({ templates: 1, versions: 1, events: 2 });

    const event = await ctx.db.query<{ outcome: string }>(
      `SELECT outcome FROM ingest_event ORDER BY received_at DESC LIMIT 1`,
    );
    expect(event.rows[0]?.outcome).toBe('deduplicated');
  });

  it('deduplicates when only declared variables change (hash is html+subject)', async () => {
    await publish(ctx.app, apiKey, payload());
    const second = await publish(
      ctx.app,
      apiKey,
      payload({
        variables: [{ name: 'planName', required: true, example: 'Pro' }],
      }),
    );
    // §7.3 defines content_hash over html + "\n" + subject only, so a
    // variables-only change is the same content and must not create a version.
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ version: 1, replayed: false });
  });

  it('returns 400 missing_idempotency_key when the header is absent', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/templates',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      payload: JSON.stringify(payload()),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('missing_idempotency_key');
    expect(response.json().error.request_id).toBe(response.headers['x-request-id']);
  });

  it('returns 400 missing_idempotency_key when the header is not a UUID', async () => {
    const response = await publish(ctx.app, apiKey, payload(), 'not-a-uuid');
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('missing_idempotency_key');
  });

  it('accepts the §13.4 deterministic 64-hex content hash as the Idempotency-Key and replays it', async () => {
    const html = payload().html;
    const subject = payload().subject;
    const key = createHash('sha256').update(`${html}\n${subject}`, 'utf8').digest('hex');

    const first = await publish(ctx.app, apiKey, payload(), key);
    expect(first.statusCode).toBe(201);
    expect(first.json().replayed).toBe(false);

    // Same content, same derived key: a replay with the same version, and the
    // upper-case variant of the same digest collapses onto the same key.
    const replay = await publish(ctx.app, apiKey, payload(), key.toUpperCase());
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({
      template_id: first.json().template_id,
      version: 1,
      replayed: true,
    });
    expect(await counts()).toEqual({ templates: 1, versions: 1, events: 1 });
  });

  it('returns 401 unauthenticated when X-Api-Key is missing', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/templates',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      },
      payload: JSON.stringify(payload()),
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('unauthenticated');
  });

  it('returns 401 unauthenticated for an unknown API key', async () => {
    const response = await publish(ctx.app, 'tg_unknown_key_value_0000000000000000000000000', payload());
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('unauthenticated');
  });

  it('returns 401 invalid_api_key for a revoked key', async () => {
    const revoked = await createApiKey(ctx.db, 'design-agent', { status: 'revoked' });
    const response = await publish(ctx.app, revoked, payload({ slug: 'other-template' }));
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('invalid_api_key');
  });

  it('returns 403 forbidden when the key lacks templates:write', async () => {
    const readOnly = await createApiKey(ctx.db, 'design-agent', { scopes: ['templates:read'] });
    const response = await publish(ctx.app, readOnly, payload({ slug: 'other-template' }));
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('forbidden');
  });

  it('returns 400 invalid_request for a malformed slug', async () => {
    const response = await publish(
      ctx.app,
      apiKey,
      payload({ slug: 'Not A Slug' as string }),
    );
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
  });

  it('returns 400 invalid_request for duplicate variable names', async () => {
    const response = await publish(
      ctx.app,
      apiKey,
      payload({
        variables: [
          { name: 'firstName', required: true },
          { name: 'firstName', required: false },
        ],
      }),
    );
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
  });

  it('returns 413 payload_too_large for a 530 KB html field (BUG-1)', async () => {
    const response = await publish(
      ctx.app,
      apiKey,
      payload({ html: 'x'.repeat(530 * 1024) }),
    );
    expect(response.statusCode).toBe(413);
    expect(response.json().error.code).toBe('payload_too_large');
    expect(response.json().error.details).toMatchObject({ field: 'html', limit: 524288 });
    expect(await counts()).toEqual({ templates: 0, versions: 0, events: 0 });
  });

  it('returns 413 payload_too_large for an oversized plain_text field (BUG-1)', async () => {
    const response = await publish(
      ctx.app,
      apiKey,
      payload({ plain_text: 'x'.repeat(530 * 1024) }),
    );
    expect(response.statusCode).toBe(413);
    expect(response.json().error.code).toBe('payload_too_large');
    expect(response.json().error.details).toMatchObject({ field: 'plain_text' });
  });

  it('returns 413 for subject/preheader over 200 characters (BUG-1)', async () => {
    const longSubject = await publish(ctx.app, apiKey, payload({ subject: 's'.repeat(201) }));
    expect(longSubject.statusCode).toBe(413);
    expect(longSubject.json().error.code).toBe('payload_too_large');
    expect(longSubject.json().error.details).toMatchObject({ field: 'subject' });

    const longPreheader = await publish(
      ctx.app,
      apiKey,
      payload({ preheader: 'p'.repeat(201) }),
    );
    expect(longPreheader.statusCode).toBe(413);
    expect(longPreheader.json().error.details).toMatchObject({ field: 'preheader' });
  });

  it('returns 413 for more than 20 tags and 50 variables (BUG-1)', async () => {
    const tags = Array.from({ length: 21 }, (_, index) => `tag-${index}`);
    const tooManyTags = await publish(ctx.app, apiKey, payload({ tags }));
    expect(tooManyTags.statusCode).toBe(413);
    expect(tooManyTags.json().error.code).toBe('payload_too_large');
    expect(tooManyTags.json().error.details).toMatchObject({ field: 'tags' });

    const variables = Array.from({ length: 51 }, (_, index) => ({ name: `v${index}` }));
    const tooManyVariables = await publish(ctx.app, apiKey, payload({ variables }));
    expect(tooManyVariables.statusCode).toBe(413);
    expect(tooManyVariables.json().error.code).toBe('payload_too_large');
    expect(tooManyVariables.json().error.details).toMatchObject({ field: 'variables' });
  });

  it('returns 413 payload_too_large when the body exceeds the 1 MB transport limit', async () => {
    const response = await publish(
      ctx.app,
      apiKey,
      payload({ html: 'x'.repeat(1024 * 1024 + 2048) }),
    );
    expect(response.statusCode).toBe(413);
    expect(response.json().error.code).toBe('payload_too_large');
  });

  it('returns 415 unsupported_media_type for a non-JSON body', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/templates',
      headers: {
        'content-type': 'text/plain',
        'x-api-key': apiKey,
        'idempotency-key': randomUUID(),
      },
      payload: 'hello',
    });
    expect(response.statusCode).toBe(415);
    expect(response.json().error.code).toBe('unsupported_media_type');
  });

  it('echoes a caller-supplied X-Request-Id', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/health/live',
      headers: { 'x-request-id': 'req-test-echo-1' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-request-id']).toBe('req-test-echo-1');
  });
});
