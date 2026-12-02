import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  createApiKey,
  makeApp,
  payload,
  publish,
  resetDb,
  type TestContext,
} from './helpers.js';

interface Spec {
  slug: string;
  name: string;
  category: string;
  tags: string[];
  agent: string;
  subject: string;
  html: string;
  status?: 'draft' | 'active' | 'archived';
}

const SPECS: Spec[] = [
  {
    slug: 'alpha-welcome',
    name: 'Alpha Welcome',
    category: 'welcome',
    tags: ['alpha', 'beta'],
    agent: 'copy-agent',
    subject: 'Welcome to Alpha',
    html: '<html><body><h1>Welcome to Alpha</h1></body></html>',
    status: 'active',
  },
  {
    slug: 'zeta-welcome',
    name: 'Zeta Welcome',
    category: 'welcome',
    tags: ['alpha'],
    agent: 'copy-agent',
    subject: 'Welcome to Zeta',
    html: '<html><body><h1>Welcome to Zeta</h1></body></html>',
    status: 'active',
  },
  {
    slug: 'mid-receipt',
    name: 'Mid Receipt',
    category: 'receipt',
    tags: ['billing'],
    agent: 'design-agent',
    subject: 'Your receipt',
    html: '<html><body><h1>Receipt</h1></body></html>',
    status: 'draft',
  },
  {
    slug: 'cart-reminder',
    name: 'Cart Reminder',
    category: 'cart',
    tags: ['commerce'],
    agent: 'lifecycle-agent',
    subject: 'Your cart is waiting',
    html: '<html><body><h1>Cart</h1></body></html>',
    status: 'active',
  },
  {
    slug: 'winback-note',
    name: 'Winback Note',
    category: 'winback',
    tags: ['reactivation'],
    agent: 'design-agent',
    subject: 'We miss you',
    html: '<html><body><h1>Winback</h1></body></html>',
    status: 'archived',
  },
];

describe('GET /api/v1/templates — list', () => {
  let ctx: TestContext;
  const keys = new Map<string, string>();

  beforeAll(async () => {
    ctx = await makeApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    keys.clear();
    for (const agent of ['copy-agent', 'design-agent', 'lifecycle-agent']) {
      keys.set(agent, await createApiKey(ctx.db, agent));
    }
    for (const [index, spec] of SPECS.entries()) {
      const key = keys.get(spec.agent);
      if (!key) throw new Error(`No key for ${spec.agent}`);
      const response = await publish(
        ctx.app,
        key,
        payload({
          slug: spec.slug,
          name: spec.name,
          description: `${spec.name} description`,
          category: spec.category,
          tags: spec.tags,
          subject: spec.subject,
          html: spec.html,
        }),
        randomUUID(),
      );
      if (response.statusCode !== 201) {
        throw new Error(`Seed publish failed for ${spec.slug}: ${response.body}`);
      }
      if (spec.status && spec.status !== 'draft') {
        await ctx.db.query(
          'UPDATE email_template SET status = $2::template_status WHERE slug = $1',
          [spec.slug, spec.status],
        );
      }
      // Deterministic ordering: index 0 is oldest, index 4 is newest.
      await ctx.db.query(
        `UPDATE email_template SET updated_at = now() - ($2 || ' days')::interval WHERE slug = $1`,
        [spec.slug, String(SPECS.length - index)],
      );
    }
  });

  async function list(query: string) {
    const response = await ctx.app.inject({ method: 'GET', url: `/api/v1/templates${query}` });
    expect(response.statusCode).toBe(200);
    return response.json();
  }

  it('returns the envelope with exact pagination math', async () => {
    const body = await list('?size=2&page=1');
    expect(body.page).toEqual({ number: 1, size: 2, total: 4, has_more: true });
    expect(body.data).toHaveLength(2);

    const lastPage = await list('?size=2&page=3');
    expect(lastPage.page).toEqual({ number: 2, size: 2, total: 4, has_more: false });
    expect(lastPage.data).toHaveLength(2);
  });

  it('clamps page below 1 to 1 and past the last page to the last page', async () => {
    expect((await list('?size=2&page=0')).page.number).toBe(1);
    expect((await list('?size=2&page=-7')).page.number).toBe(1);
    const pastEnd = await list('?size=2&page=99');
    expect(pastEnd.page.number).toBe(2);
    expect(pastEnd.page.has_more).toBe(false);
    expect(pastEnd.data).toHaveLength(2);
  });

  it('clamps size to 1..100 with a default of 24', async () => {
    expect((await list('')).page.size).toBe(24);
    expect((await list('?size=1000')).page.size).toBe(100);
    expect((await list('?size=0')).page.size).toBe(1);
    expect((await list('?size=not-a-number')).page.size).toBe(24);
  });

  it('searches name/description/subject with q', async () => {
    const body = await list('?q=welcome');
    expect(body.page.total).toBe(2);
    expect(body.data.map((row: { slug: string }) => row.slug).sort()).toEqual([
      'alpha-welcome',
      'zeta-welcome',
    ]);
  });

  it('filters by exact category', async () => {
    const body = await list('?category=receipt');
    expect(body.page.total).toBe(1);
    expect(body.data[0].slug).toBe('mid-receipt');
  });

  it('filters by tag with AND semantics for repeated tags', async () => {
    const both = await list('?tag=alpha&tag=beta');
    expect(both.page.total).toBe(1);
    expect(both.data[0].slug).toBe('alpha-welcome');

    const alphaOnly = await list('?tag=alpha');
    expect(alphaOnly.page.total).toBe(2);
  });

  it('filters by source_agent with OR semantics for repeated values', async () => {
    const copyOnly = await list('?source_agent=copy-agent');
    expect(copyOnly.page.total).toBe(2);

    const copyOrDesign = await list('?source_agent=copy-agent&source_agent=design-agent');
    expect(copyOrDesign.page.total).toBe(3);
    expect(
      new Set(copyOrDesign.data.map((row: { source_agent: string }) => row.source_agent)),
    ).toEqual(new Set(['copy-agent', 'design-agent']));
  });

  it('filters by status', async () => {
    expect((await list('?status=active')).page.total).toBe(3);
    expect((await list('?status=draft')).page.total).toBe(1);
    expect((await list('?status=archived')).page.total).toBe(1);
  });

  it('defaults to active + draft so a fresh publish is visible (BUG-2 / D1)', async () => {
    const body = await list('');
    expect(body.page.total).toBe(4);
    const slugs = body.data.map((row: { slug: string }) => row.slug);
    expect(slugs).toContain('mid-receipt'); // a draft
    expect(slugs).not.toContain('winback-note'); // archived is opt-in
  });

  it('accepts repeated and comma-separated status values', async () => {
    const repeated = await list('?status=active&status=draft');
    expect(repeated.page.total).toBe(4);

    const withArchived = await list('?status=active&status=draft&status=archived');
    expect(withArchived.page.total).toBe(5);

    const comma = await list('?status=active,draft');
    expect(comma.page.total).toBe(4);
  });

  it('rejects an unknown status value with 400 invalid_request', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/templates?status=published',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
  });

  it('sorts by name ascending and updated_at descending', async () => {
    const byName = await list('?sort=name');
    expect(byName.data.map((row: { name: string }) => row.name)).toEqual([
      'Alpha Welcome',
      'Cart Reminder',
      'Mid Receipt',
      'Zeta Welcome',
    ]);

    const byUpdated = await list('?sort=updated_at');
    expect(byUpdated.data[0].slug).toBe('cart-reminder');

    const byCreated = await list('?sort=created_at');
    expect(byCreated.page.total).toBe(4);
  });

  it('returns current_version metadata in each row', async () => {
    const body = await list('?q=alpha');
    const row = body.data[0];
    expect(row.current_version).toMatchObject({
      version: 1,
      subject: 'Welcome to Alpha',
      thumbnail_url: null,
    });
    expect(row.updated_at).toMatch(/Z$/);
  });
});
