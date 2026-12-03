/**
 * Integration test against a *running* API (card P3-C).
 *
 * Guarded by `GALLERY_TEST_URL`. The API key comes from `GALLERY_TEST_API_KEY`
 * or `GALLERY_API_KEY`. When the URL is absent the suite is skipped with a
 * visible message, so a plain `pnpm test` stays green on a host with no server.
 *
 * Run it with:
 *   GALLERY_TEST_URL=http://127.0.0.1:3000/api/v1 \
 *   GALLERY_TEST_API_KEY=tg_… \
 *   pnpm --filter @template-gallery/producer test
 */
import { describe, expect, it } from 'vitest';
import { publishTemplate } from '../src/index.js';

const url = process.env.GALLERY_TEST_URL;
const apiKey = process.env.GALLERY_TEST_API_KEY ?? process.env.GALLERY_API_KEY;

if (!url) {
  console.log('[integration] skipped — GALLERY_TEST_URL is not set (no API to publish to).');
} else if (!apiKey) {
  console.log('[integration] skipped — set GALLERY_TEST_API_KEY (or GALLERY_API_KEY) to publish.');
}

const suite = url && apiKey ? describe : describe.skip;

suite('live API: publish, then replay', () => {
  it('publishes a real template and replays it with the same version', async () => {
    // Unique slug per run so repeated runs never collide with old versions.
    const slug = `sdk-it-${Date.now().toString(36)}`;
    const html = `<!doctype html><html><head><title>SDK integration ${slug}</title></head><body><h1>Integration</h1></body></html>`;
    const input = {
      slug,
      name: `SDK integration ${slug}`,
      html,
      category: 'integration-test',
      tags: ['sdk', 'integration'],
      sourceAgent: 'sdk-integration-test',
    };
    const options = { baseUrl: url as string, apiKey: apiKey as string, retries: 1 };

    const first = await publishTemplate(input, options);
    expect(first.slug).toBe(slug);
    expect(first.version).toBe(1);
    expect(first.replayed).toBe(false);
    expect(first.contentHash).toMatch(/^[0-9a-f]{64}$/);

    // Byte-identical republish: the deterministic key must trigger a replay,
    // not a second version (§7.3, D4).
    const second = await publishTemplate(input, options);
    expect(second.replayed).toBe(true);
    expect(second.version).toBe(first.version);
    expect(second.templateId).toBe(first.templateId);
    expect(second.contentHash).toBe(first.contentHash);

    // An intentional edit creates version 2 under the same slug.
    const third = await publishTemplate({ ...input, html: `${html}<!-- edit -->` }, options);
    expect(third.replayed).toBe(false);
    expect(third.version).toBe(first.version + 1);
    expect(third.templateId).toBe(first.templateId);
  });
});
