// Test database provisioning. Runs before any test module imports src/db.ts.
//
// Contract:
//   1. Every test run uses TEST_DATABASE_URL, never DATABASE_URL.
//   2. The database is created when missing and the same migrations are applied.
//   3. If the resolved test DSN equals the resolved app DSN we abort loudly — a
//      truncate must never be able to reach development data.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';

export const DEFAULT_TEST_DATABASE_URL =
  'postgres://template_app:template_app_dev@127.0.0.1:5432/template_gallery_test';

const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'migrations',
);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * The application DSN as the app will see it. Prefers an explicitly exported
 * DATABASE_URL, then falls back to the repo `.env` so the guard cannot be
 * bypassed just because dotenv has not run yet.
 */
function resolveAppDsn(env: NodeJS.ProcessEnv): string | undefined {
  const explicit = env.DATABASE_URL?.trim();
  if (explicit) return explicit;
  try {
    const parsed = dotenv.parse(readFileSync(path.join(REPO_ROOT, '.env')));
    return parsed.DATABASE_URL?.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Normalizes a DSN so equivalent spellings compare equal. */
function normalizeDsn(dsn: string): string {
  const url = new URL(dsn);
  url.hash = '';
  url.search = '';
  if (url.pathname !== '/') url.pathname = url.pathname.replace(/\/+$/, '');
  return url.toString();
}

export interface ResolvedTestDsn {
  testUrl: string;
  adminUrl: string;
}

/**
 * Resolves the test DSN and enforces the isolation guard. Throws before any
 * connection is opened when the test and application DSNs overlap.
 */
export function resolveTestDsn(env: NodeJS.ProcessEnv = process.env): ResolvedTestDsn {
  const testUrl = env.TEST_DATABASE_URL?.trim() || DEFAULT_TEST_DATABASE_URL;
  const appUrl = resolveAppDsn(env);

  if (appUrl && normalizeDsn(testUrl) === normalizeDsn(appUrl)) {
    throw new Error(
      'Refusing to run tests: TEST_DATABASE_URL resolves to the same database as ' +
        'DATABASE_URL. Tests truncate their database; point TEST_DATABASE_URL at a ' +
        'dedicated database (default: template_gallery_test).',
    );
  }

  const adminUrl = env.TEST_ADMIN_DATABASE_URL?.trim() || toMaintenanceUrl(testUrl);
  return { testUrl, adminUrl };
}

function toMaintenanceUrl(dsn: string): string {
  const url = new URL(dsn);
  url.pathname = '/postgres';
  return url.toString();
}

function quoteIdent(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

async function ensureDatabase(resolved: ResolvedTestDsn): Promise<void> {
  const target = new URL(resolved.testUrl);
  const database = decodeURIComponent(target.pathname.replace(/^\//, ''));
  if (!database) throw new Error(`TEST_DATABASE_URL has no database name: ${resolved.testUrl}`);

  const admin = new pg.Client({ connectionString: resolved.adminUrl });
  await admin.connect();
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    if ((exists.rowCount ?? 0) === 0) {
      try {
        await admin.query(`CREATE DATABASE ${quoteIdent(database)}`);
      } catch (error) {
        // Another worker created it between the check and the CREATE.
        if ((error as { code?: string }).code !== '42P04') throw error;
      }
    }
  } finally {
    await admin.end();
  }
}

async function applyMigrations(testUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: testUrl });
  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existing = await client.query(
        'SELECT checksum FROM schema_migrations WHERE version = $1',
        [file],
      );
      if ((existing.rowCount ?? 0) > 0) {
        if (existing.rows[0].checksum !== checksum) {
          throw new Error(
            `Migration ${file} was modified after being applied to the test database.`,
          );
        }
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
          [file, checksum],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } finally {
    await client.end();
  }
}

let provisioning: Promise<void> | undefined;

/**
 * Idempotently provisions the test database. Safe to call from every test
 * worker; the work is memoized per process and duplicate CREATEs are ignored.
 */
export function provisionTestDatabase(resolved = resolveTestDsn()): Promise<void> {
  if (!provisioning) {
    provisioning = (async () => {
      try {
        await ensureDatabase(resolved);
      } catch (error) {
        if ((error as { code?: string }).code === '42501') {
          throw new Error(
            'Cannot create the test database: the TEST_DATABASE_URL role lacks CREATEDB. ' +
              'Grant it (ALTER ROLE template_app CREATEDB) or set TEST_ADMIN_DATABASE_URL ' +
              'to a role that can create databases.',
          );
        }
        throw error;
      }
      await applyMigrations(resolved.testUrl);
    })();
  }
  return provisioning;
}
