import { describe, expect, it } from 'vitest';
import { GalleryError } from '../src/errors.js';
import { publishMany, publishTemplate } from '../src/index.js';
import { BASE, KEY, input, json, noWait, okBody, stubFetch } from './helpers.js';

const env = { GALLERY_API_URL: BASE, GALLERY_API_KEY: KEY };

describe('publishMany', () => {
  it('publishes sequentially in input order with a delay between items', async () => {
    const order: string[] = [];
    const sleeps: number[] = [];
    const fetchImpl = (async (arg: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { slug: string };
      order.push(body.slug);
      // Yield so an implementation that fired concurrently would interleave.
      await new Promise((resolve) => setTimeout(resolve, 1));
      return json(okBody({ slug: body.slug }), 201);
    }) as typeof fetch;

    const results = await publishMany(
      [input({ slug: 'one' }), input({ slug: 'two' }), input({ slug: 'three' })],
      {
        fetchImpl,
        betweenMs: 7,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        env,
      },
    );

    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    expect(order).toEqual(['one', 'two', 'three']);
    expect(sleeps).toEqual([7, 7]);
    expect(results.map((result) => (result.status === 'fulfilled' ? result.value.slug : ''))).toEqual([
      'one',
      'two',
      'three',
    ]);
  });

  it('captures a failure as a rejected settled result and keeps going', async () => {
    let index = 0;
    const fetchImpl = (async () => {
      index += 1;
      if (index === 1) {
        return json({ error: { code: 'invalid_request', message: 'bad slug' } }, 400);
      }
      return json(okBody({ slug: 'second' }), 201);
    }) as typeof fetch;

    const results = await publishMany([input({ slug: 'first' }), input({ slug: 'second' })], {
      fetchImpl,
      sleep: noWait,
      env,
    });

    expect(results[0]?.status).toBe('rejected');
    expect((results[0] as PromiseRejectedResult).reason).toBeInstanceOf(GalleryError);
    expect(results[1]?.status).toBe('fulfilled');
    expect((results[1] as PromiseFulfilledResult<{ slug: string }>).value.slug).toBe('second');
  });

  it('does not sleep between dry-run plans', async () => {
    const { fetchImpl } = stubFetch([() => json(okBody())]);
    const sleeps: number[] = [];
    const results = await publishMany([input({ slug: 'aa' }), input({ slug: 'bb' })], {
      dryRun: true,
      fetchImpl,
      baseUrl: BASE,
      apiKey: KEY,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      env,
    });
    expect(sleeps).toEqual([]);
    expect(results).toHaveLength(2);
    expect(results[0]?.status === 'fulfilled' && results[0].value.dryRun).toBe(true);
  });
});

describe('publishTemplate configuration', () => {
  it('fails fast with missing_config when no base URL is configured', async () => {
    await expect(publishTemplate(input(), { env: {} })).rejects.toMatchObject({
      code: 'missing_config',
      message: expect.stringContaining('GALLERY_API_URL'),
    });
  });

  it('fails fast with missing_config when no API key is configured', async () => {
    await expect(publishTemplate(input(), { env: { GALLERY_API_URL: BASE } })).rejects.toMatchObject({
      code: 'missing_config',
      message: expect.stringContaining('GALLERY_API_KEY'),
    });
  });
});
