import { createHash, randomUUID } from 'node:crypto';

/**
 * The server's `content_hash` input, verbatim (§7.3):
 *
 *   sha256( utf8(html) + "\n" + utf8(subject) )
 *
 * Byte order is **html, then "\n", then subject**. ADR 0004 D4's prose wrote
 * `subject + "\n" + html`, but its binding definition is "the server's
 * `content_hash` input"; §13.4's reconciliation note resolves it the same way,
 * and `api/src/routes/templates.ts#contentHash` is the code of record. Sending
 * anything else would make the SDK's key disagree with the version the server
 * computes, so the two must never drift.
 *
 * Why the key is the hash (D4): a retried publish resends the identical key and
 * is replayed by the server, while an intentional edit produces a new hash and
 * therefore a new version. No random key means no duplicate version on a
 * dropped response.
 */
export function contentHash(html: string, subject: string): string {
  return createHash('sha256').update(`${html}\n${subject}`, 'utf8').digest('hex');
}

/** Deterministic `Idempotency-Key` for one publish (§13.4, D4). */
export function deriveIdempotencyKey(input: { html: string; subject: string }): string {
  return contentHash(input.html, input.subject);
}

/**
 * Operator-forced republish of unchanged content (`--new-idempotency`): a fresh
 * random key, which the server accepts as a UUID v4. Only intentional.
 */
export function newIdempotencyKey(): string {
  return randomUUID();
}

/** True when `value` is a 64-char lowercase sha256 hex digest. */
export function isContentHashKey(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}
