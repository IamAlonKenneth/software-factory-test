import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

export const DEFAULT_DATABASE_URL =
  'postgres://template_app:template_app_dev@127.0.0.1:5432/template_gallery';

function loadEnv(): void {
  for (const candidate of ['.env', '../.env', '../../.env']) {
    const file = path.resolve(process.cwd(), candidate);
    if (fs.existsSync(file)) {
      dotenv.config({ path: file });
      return;
    }
  }
}

loadEnv();

export interface Db {
  pool: Pool;
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<T>>;
  close(): Promise<void>;
}

export function createDb(
  connectionString: string = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
): Db {
  const pool = new Pool({ connectionString, max: 10 });
  return {
    pool,
    query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      params?: readonly unknown[],
    ): Promise<QueryResult<T>> {
      return pool.query<T>(text, params as unknown[] | undefined);
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}

export async function withTransaction<T>(
  db: Db,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === '23505'
  );
}
