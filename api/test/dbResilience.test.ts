// BUG-7 regression: an idle pooled client whose backend is terminated must be
// logged and discarded, and the process must keep answering requests.
import { describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp, loadConfig } from '../src/app.js';
import { createDb } from '../src/db.js';
import { createStorage } from '../src/storage/index.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(
  check: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await sleep(50);
  }
}

describe('BUG-7 — a lost backend does not kill the API', () => {
  it('logs the pool error, survives, and reconnects on the next request', async () => {
    const notices: Array<{ obj: Record<string, unknown>; msg?: string }> = [];
    const db = createDb(process.env.DATABASE_URL, {
      warn: (obj, msg) => {
        notices.push({ obj, msg });
      },
    });
    const config = loadConfig();
    const storage = createStorage('fs', './var/test-storage', config.publicBaseUrl);
    const app = buildApp({ db, storage, config, logger: false });
    await app.ready();

    const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await admin.connect();
    try {
      // Open one pooled connection and leave it idle in the pool.
      await db.query('SELECT 1');

      const terminated = await admin.query<{ pid: number }>(
        `SELECT pg_terminate_backend(pid) AS pid
           FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()`,
      );
      // The pool's idle client must have been among the terminated backends.
      expect(terminated.rows.length).toBeGreaterThanOrEqual(1);

      // The error handler (registered by createDb) runs and does not throw.
      await waitFor(() => (notices.length > 0 ? notices : undefined));
      expect(notices[0]?.msg).toMatch(/pool client error/i);

      // The process is still servicing requests; pg-pool opened a fresh client.
      const health = await waitFor(async () => {
        const response = await app.inject({ method: 'GET', url: '/api/v1/health' });
        return response.statusCode === 200 ? response : undefined;
      });
      expect(health.json().checks).toEqual({ database: 'ok', object_storage: 'ok' });

      const again = await db.query<{ ok: number }>('SELECT 1 AS ok');
      expect(again.rows[0]?.ok).toBe(1);
    } finally {
      await admin.end();
      await app.close();
      await db.close();
    }
  });
});
