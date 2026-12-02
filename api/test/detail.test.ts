import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createApiKey,
  makeApp,
  payload,
  publish,
  resetDb,
  type TestContext,
} from './helpers.js';

describe('detail and version history', () => {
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
    apiKey = await createApiKey(ctx.db);
  });

  async function createFiveVersions() {
    for (let version = 1; version <= 5; version += 1) {
      const response = await publish(
        ctx.app,
        apiKey,
        payload({
          slug: 'versioned-template',
          name: 'Versioned Template',
          subject: `Version ${version}`,
          html: `<html><body><h1>Version ${version}</h1></body></html>`,
        }),
      );
      expect(response.statusCode).toBe(201);
    }
  }

  it('returns the detail with raw html and sanitized preview_html as siblings', async () => {
    const hostile = `<!doctype html><html><head><style>@import url("https://evil.example/x.css");</style></head>
<body onload="steal()"><script>alert('xss')</script>
<table width="600" style="border-collapse:collapse"><tr><td style="padding:8px">Hi {{firstName}}</td></tr></table>
<img src="https://cdn.example.com/a.png" onerror="alert(2)">
</body></html>`;
    const created = await publish(
      ctx.app,
      apiKey,
      payload({ slug: 'hostile-html', name: 'Hostile HTML', html: hostile }),
    );
    expect(created.statusCode).toBe(201);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/templates/hostile-html',
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.slug).toBe('hostile-html');
    expect(body.version_count).toBe(1);
    expect(body.current_version.version).toBe(1);
    expect(body.current_version.html).toContain("<script>alert('xss')</script>");
    expect(body.current_version.preview_html).not.toContain('<script');
    expect(body.current_version.preview_html).not.toContain('onerror');
    expect(body.current_version.preview_html).not.toContain('onload');
    expect(body.current_version.preview_html).toContain('<table');
    expect(body.current_version.preview_html).toContain('style="padding:8px"');
    expect(body.current_version.preview_html).toContain('Hi {{firstName}}');
  });

  it('returns 404 not_found for an unknown slug, with the error envelope', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/templates/no-such-template',
    });
    expect(response.statusCode).toBe(404);
    const body = response.json();
    expect(body.error.code).toBe('not_found');
    expect(body.error.message).toContain('no-such-template');
    expect(body.error.request_id).toBe(response.headers['x-request-id']);
  });

  it('paginates versions with an opaque cursor, newest first', async () => {
    await createFiveVersions();

    const first = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/templates/versioned-template/versions?limit=2',
    });
    expect(first.statusCode).toBe(200);
    const firstBody = first.json();
    expect(firstBody.data.map((row: { version: number }) => row.version)).toEqual([5, 4]);
    expect(firstBody.data[0].is_current).toBe(true);
    expect(firstBody.data[1].is_current).toBe(false);
    expect(firstBody.pagination.has_more).toBe(true);
    expect(typeof firstBody.pagination.next_cursor).toBe('string');

    const second = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/templates/versioned-template/versions?limit=2&cursor=${encodeURIComponent(
        firstBody.pagination.next_cursor,
      )}`,
    });
    const secondBody = second.json();
    expect(secondBody.data.map((row: { version: number }) => row.version)).toEqual([3, 2]);
    expect(secondBody.pagination.has_more).toBe(true);

    const third = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/templates/versioned-template/versions?limit=2&cursor=${encodeURIComponent(
        secondBody.pagination.next_cursor,
      )}`,
    });
    const thirdBody = third.json();
    expect(thirdBody.data.map((row: { version: number }) => row.version)).toEqual([1]);
    expect(thirdBody.pagination).toEqual({ next_cursor: null, has_more: false });
  });

  it('returns one specific version including full html', async () => {
    await createFiveVersions();
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/templates/versioned-template/versions/2',
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.version).toBe(2);
    expect(body.subject).toBe('Version 2');
    expect(body.html).toContain('Version 2');
    expect(body.preview_html).toContain('Version 2');
    expect(body.content_hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('returns 404 for an unknown version and for versions of an unknown slug', async () => {
    await createFiveVersions();
    const unknownVersion = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/templates/versioned-template/versions/99',
    });
    expect(unknownVersion.statusCode).toBe(404);
    expect(unknownVersion.json().error.code).toBe('not_found');

    const unknownSlug = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/templates/nope/versions',
    });
    expect(unknownSlug.statusCode).toBe(404);
    expect(unknownSlug.json().error.code).toBe('not_found');
  });
});
