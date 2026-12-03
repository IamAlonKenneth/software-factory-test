/**
 * Storage keys are generated server-side from server-owned identifiers (UUIDs,
 * integers, sha256 hex — spec §9.1). This guard is defence in depth: a key that
 * somehow contains traversal or shell-hostile characters is rejected before it
 * reaches a filesystem path or an S3 request.
 */
export function assertSafeKey(key: string): void {
  if (!/^[A-Za-z0-9._/-]+$/.test(key) || key.includes('..') || key.startsWith('/')) {
    throw new Error(`Unsafe storage key: ${key}`);
  }
}
