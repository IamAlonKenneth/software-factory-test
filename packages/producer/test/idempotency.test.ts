import { describe, expect, it } from 'vitest';
import {
  contentHash,
  deriveIdempotencyKey,
  isContentHashKey,
  newIdempotencyKey,
} from '../src/idempotency.js';

describe('idempotency key derivation (§7.3 / §13.4 D4)', () => {
  it('hashes html, then "\\n", then subject — the server content_hash input', () => {
    // Independent vector: printf 'abc\nsubject' | sha256sum
    expect(contentHash('abc', 'subject')).toBe(
      '36d9e771c5385a3b645cc7694d113df090767fa6ba5bd1bde7675e72fb4ca75b',
    );
  });

  it('is order-sensitive (html first), so it matches the server', () => {
    expect(contentHash('abc', 'subject')).not.toBe(contentHash('subject', 'abc'));
  });

  it('deriveIdempotencyKey returns a 64-char lowercase hex digest', () => {
    const key = deriveIdempotencyKey({ html: '<h1>Hi</h1>', subject: 'Hello' });
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(isContentHashKey(key)).toBe(true);
  });

  it('is deterministic for identical content and changes with the content', () => {
    const a = deriveIdempotencyKey({ html: '<p>a</p>', subject: 's' });
    const b = deriveIdempotencyKey({ html: '<p>a</p>', subject: 's' });
    const c = deriveIdempotencyKey({ html: '<p>a</p>!', subject: 's' });
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });

  it('newIdempotencyKey is a UUID v4 for the deliberate-republish path', () => {
    expect(newIdempotencyKey()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('isContentHashKey rejects uppercase and malformed values', () => {
    expect(isContentHashKey('A'.repeat(64))).toBe(false);
    expect(isContentHashKey('abc')).toBe(false);
  });
});
