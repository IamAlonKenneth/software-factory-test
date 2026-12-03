import { describe, expect, it } from 'vitest';
import { GalleryError } from '../src/errors.js';
import { publishTemplate } from '../src/index.js';
import { deriveIdempotencyKey } from '../src/idempotency.js';
import { BASE, KEY, input, json, noWait, okBody, stubFetch } from './helpers.js';

const env = { GALLERY_API_URL: BASE, GALLERY_API_KEY: KEY };

async function capture(promise: Promise<unknown>): Promise<GalleryError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(GalleryError);
    return error as GalleryError;
  }
  throw new Error('expected the promise to reject');
}

describe('publishTemplate — happy path', () => {
  it('sends one POST with auth, content-type and the derived key, and maps the response', async () => {
    const { calls, fetchImpl } = stubFetch([() => json(okBody(), 201)]);
    const result = await publishTemplate(input(), { fetchImpl, sleep: noWait, env });

    expect(result).toEqual({
      templateId: '11111111-2222-4333-8444-555555555555',
      slug: 'welcome-email',
      version: 1,
      url: 'http://127.0.0.1:3000/templates/welcome-email',
      replayed: false,
      contentHash: 'a'.repeat(64),
      thumbnailUrl: null,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/templates`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.headers['x-api-key']).toBe(KEY);
    expect(calls[0]?.headers['content-type']).toBe('application/json');
    expect(calls[0]?.headers['idempotency-key']).toBe(
      deriveIdempotencyKey({ html: input().html, subject: 'Welcome to {{product}}!' }),
    );
    const sent = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    expect(sent.slug).toBe('welcome-email');
    expect(sent.subject).toBe('Welcome to {{product}}!');
    expect('source_agent' in sent).toBe(false);
    expect('status' in sent).toBe(false);
  });

  it('flags a replay (200 + replayed: true) and returns the same version', async () => {
    const replayBody = okBody({ replayed: true, version: 3 });
    const { calls, fetchImpl } = stubFetch([() => json(replayBody, 200)]);
    const result = await publishTemplate(input(), { fetchImpl, sleep: noWait, env });
    expect(calls).toHaveLength(1);
    expect(result.replayed).toBe(true);
    expect(result.version).toBe(3);
  });
});

describe('retry policy (§13.4)', () => {
  it('retries a 503, succeeds on the second attempt, and resends the same key', async () => {
    const { calls, fetchImpl } = stubFetch([
      () =>
        json(
          { error: { code: 'service_unavailable', message: 'try later', request_id: 'req_503' } },
          503,
        ),
      () => json(okBody(), 201),
    ]);
    const result = await publishTemplate(input(), { fetchImpl, sleep: noWait, env });

    expect(result.version).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.headers['idempotency-key']).toBe(calls[1]?.headers['idempotency-key']);
    expect(calls[0]?.headers['idempotency-key']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives up after 3 attempts and surfaces the last error', async () => {
    const { calls, fetchImpl } = stubFetch([() => json({ error: { code: 'internal', message: 'boom' } }, 500)]);
    const error = await capture(publishTemplate(input(), { fetchImpl, sleep: noWait, env }));
    expect(calls).toHaveLength(3);
    expect(error.status).toBe(500);
    expect(error.code).toBe('server_error');
  });

  it('retries a network error, then succeeds', async () => {
    let first = true;
    const { calls, fetchImpl } = stubFetch([
      () => {
        if (first) {
          first = false;
          throw new TypeError('fetch failed');
        }
        return json(okBody(), 201);
      },
    ]);
    const result = await publishTemplate(input(), { fetchImpl, sleep: noWait, env });
    expect(result.templateId).toBe('11111111-2222-4333-8444-555555555555');
    expect(calls).toHaveLength(2);
  });

  it('never retries a 400', async () => {
    const { calls, fetchImpl } = stubFetch([
      () => json({ error: { code: 'invalid_request', message: "Field 'slug' is invalid." } }, 400),
    ]);
    const error = await capture(publishTemplate(input(), { fetchImpl, sleep: noWait, env }));
    expect(calls).toHaveLength(1);
    expect(error.status).toBe(400);
    expect(error.code).toBe('invalid_request');
  });

  it('never retries a 401 and attaches the documented fix hint', async () => {
    const { calls, fetchImpl } = stubFetch([
      () => json({ error: { code: 'unauthenticated', message: 'Missing or unknown API key.' } }, 401),
    ]);
    const error = await capture(publishTemplate(input(), { fetchImpl, sleep: noWait, env }));
    expect(calls).toHaveLength(1);
    expect(error.code).toBe('unauthenticated');
    expect(error.fix).toContain('GALLERY_API_KEY');
    expect(error.requestId).toBe('req_test');
  });

  it('maps 409 and 413 to their documented hints', async () => {
    const conflict = await capture(
      publishTemplate(input(), {
        env,
        sleep: noWait,
        fetchImpl: stubFetch([() => json({ error: { code: 'conflict', message: 'slug taken' } }, 409)])
          .fetchImpl,
      }),
    );
    expect(conflict.fix).toContain('slug conflict');

    const tooLarge = await capture(
      publishTemplate(input(), {
        env,
        sleep: noWait,
        fetchImpl: stubFetch([() => json({ error: { code: 'payload_too_large', message: 'too big' } }, 413)])
          .fetchImpl,
      }),
    );
    expect(tooLarge.fix).toContain('512 KB');
  });

  it('honours Retry-After on 429 and retries 3 times', async () => {
    const { calls, fetchImpl } = stubFetch([
      () =>
        json({ error: { code: 'rate_limited', message: 'slow down' } }, 429, {
          'retry-after': '0',
        }),
    ]);
    const error = await capture(publishTemplate(input(), { fetchImpl, sleep: noWait, env }));
    expect(calls).toHaveLength(3);
    expect(error.code).toBe('rate_limited');
  });

  it('reports a timeout with a fix hint and no key leakage', async () => {
    const hang = (async (_arg: unknown, init?: RequestInit) => {
      await new Promise((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        setTimeout(resolve, 5_000).unref?.();
      });
      return json(okBody());
    }) as typeof fetch;
    const error = await capture(
      publishTemplate(input(), { fetchImpl: hang, sleep: noWait, timeoutMs: 20, retries: 1, env }),
    );
    expect(error.code).toBe('timeout');
    expect(error.fix).toContain('timeoutMs');
    expect(error.message).not.toContain(KEY);
  });
});

describe('secret hygiene', () => {
  it('never puts the API key in any error message, fix or JSON payload', async () => {
    const leakedMessage = `Invalid key ${KEY} supplied`;
    const { fetchImpl } = stubFetch([
      () => json({ error: { code: 'unauthenticated', message: leakedMessage } }, 401),
    ]);
    const error = await capture(publishTemplate(input(), { fetchImpl, sleep: noWait, env }));
    const jsonText = JSON.stringify(error.toJSON());
    for (const text of [error.message, error.fix ?? '', jsonText]) {
      expect(text).not.toContain(KEY);
    }
    expect(error.message).toContain('[redacted]');
  });

  it('never puts the API key in a network-error message', async () => {
    const fetchImpl = (async () => {
      throw new TypeError(`connect ECONNREFUSED (key was ${KEY})`);
    }) as typeof fetch;
    const error = await capture(publishTemplate(input(), { fetchImpl, sleep: noWait, env }));
    expect(error.code).toBe('network_error');
    expect(error.message).not.toContain(KEY);
  });
});
