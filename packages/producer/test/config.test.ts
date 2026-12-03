import { describe, expect, it } from 'vitest';
import { GalleryError } from '../src/errors.js';
import {
  extractTitle,
  normalizeBaseUrl,
  planPublish,
  resolveApiKey,
  resolveBaseUrl,
  resolveSubject,
  validateInput,
} from '../src/client.js';
import { BASE, KEY, input, json, okBody, stubFetch } from './helpers.js';

describe('config resolution (§13.4)', () => {
  it('resolves the explicit option over env', () => {
    expect(resolveBaseUrl({ baseUrl: 'http://explicit:9000' }, { GALLERY_API_URL: 'http://env:1' })).toBe(
      'http://explicit:9000/api/v1',
    );
    expect(resolveApiKey({ apiKey: 'explicit-key' }, { GALLERY_API_KEY: 'env-key' })).toBe('explicit-key');
  });

  it('falls back to GALLERY_* then TEMPLATE_GALLERY_* env aliases', () => {
    expect(resolveBaseUrl({}, { TEMPLATE_GALLERY_URL: 'http://alias:3000/api/v1' })).toBe(
      'http://alias:3000/api/v1',
    );
    expect(resolveApiKey({}, { TEMPLATE_GALLERY_API_KEY: 'alias-key' })).toBe('alias-key');
  });

  it('names the missing variable in the error message', () => {
    try {
      resolveBaseUrl({}, {});
      throw new Error('expected a throw');
    } catch (error) {
      expect(error).toBeInstanceOf(GalleryError);
      expect((error as GalleryError).code).toBe('missing_config');
      expect((error as GalleryError).message).toContain('GALLERY_API_URL');
    }
    try {
      resolveApiKey({}, {});
      throw new Error('expected a throw');
    } catch (error) {
      expect((error as GalleryError).message).toContain('GALLERY_API_KEY');
    }
  });

  it('normalizes a bare origin and keeps an /api/v1 suffix', () => {
    expect(normalizeBaseUrl('http://localhost:3000')).toBe('http://localhost:3000/api/v1');
    expect(normalizeBaseUrl('http://localhost:3000/')).toBe('http://localhost:3000/api/v1');
    expect(normalizeBaseUrl(`${BASE}/`)).toBe(BASE);
  });
});

describe('subject and title derivation', () => {
  it('reads and decodes <title>', () => {
    expect(extractTitle('<html><head><title>  Welcome &amp; hello </title></head></html>')).toBe(
      'Welcome & hello',
    );
    expect(extractTitle('<html><body>no title</body></html>')).toBeNull();
  });

  it('prefers explicit subject, then title, then name', () => {
    expect(resolveSubject(input({ subject: 'Explicit' }))).toBe('Explicit');
    expect(resolveSubject(input())).toBe('Welcome to {{product}}!');
    expect(resolveSubject(input({ html: '<p>no title</p>' }))).toBe('Welcome Email');
  });
});

describe('input validation (§13 caps)', () => {
  it('rejects a bad slug, empty html and oversized html', () => {
    expect(() => validateInput(input({ slug: 'Bad Slug' }))).toThrow(/Invalid slug/);
    expect(() => validateInput(input({ html: '' }))).toThrow(/non-empty/);
    // 512 KB is measured in bytes: three-byte characters must count as three.
    const html = '€'.repeat(180_000);
    expect(Buffer.byteLength(html, 'utf8')).toBeGreaterThan(524288);
    expect(() => validateInput(input({ html }))).toThrow(/512 KB/);
  });

  it('rejects duplicate variables and overlong subjects', () => {
    expect(() =>
      validateInput(
        input({
          variables: [
            { name: 'product', required: true },
            { name: 'product', required: false },
          ],
        }),
      ),
    ).toThrow(/Duplicate variable/);
    expect(() => validateInput(input({ subject: 'x'.repeat(201) }))).toThrow(/Invalid subject/);
  });

  it('builds the exact wire body and does not send status', () => {
    const body = validateInput(
      input({
        description: 'd',
        category: 'onboarding',
        preheader: 'p',
        status: 'active',
        variables: [{ name: 'product', required: true, example: 'Acme' }],
      }),
    );
    expect(body).toEqual({
      slug: 'welcome-email',
      name: 'Welcome Email',
      subject: 'Welcome to {{product}}!',
      html: input().html,
      description: 'd',
      category: 'onboarding',
      preheader: 'p',
      tags: ['onboarding'],
      variables: [{ name: 'product', required: true, example: 'Acme' }],
    });
    expect('status' in body).toBe(false);
  });
});

describe('planPublish (dry run)', () => {
  it('returns the exact request and never touches fetch', () => {
    const { calls, fetchImpl } = stubFetch([() => json(okBody())]);
    const plan = planPublish(input(), { dryRun: true, baseUrl: BASE, apiKey: KEY, fetchImpl }, {});
    expect(calls).toHaveLength(0);
    expect(plan.method).toBe('POST');
    expect(plan.url).toBe(`${BASE}/templates`);
    expect(plan.idempotencyKey).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.headers['x-api-key']).toBe('[redacted]');
    expect(plan.body.subject).toBe('Welcome to {{product}}!');
  });

  it('does not require an API key to plan', () => {
    expect(() => planPublish(input(), { baseUrl: BASE }, {})).not.toThrow();
  });
});
