import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp, loadConfig, type AppConfig } from '../src/app.js';
import { createDb, type Db } from '../src/db.js';
import { createStorage, type StorageDriver } from '../src/storage/index.js';
import { generateApiKey } from '../src/auth.js';
import type { ProxyRouteOptions } from '../src/proxy.js';

export interface TestContext {
  app: FastifyInstance;
  db: Db;
  config: AppConfig;
  close(): Promise<void>;
}

export interface MakeAppOptions {
  /** Stub the image proxy hop so route tests never touch DNS or the network. */
  proxy?: ProxyRouteOptions;
  /** Per-test config overrides (e.g. THUMBNAILS=on/off). */
  config?: Partial<AppConfig>;
  /** Replace the storage driver (e.g. an s3 stub for route tests). */
  storage?: StorageDriver;
}

export async function makeApp(options: MakeAppOptions = {}): Promise<TestContext> {
  const config: AppConfig = { ...loadConfig(), ...(options.config ?? {}) };
  const db = createDb();
  const storage =
    options.storage ?? createStorage('fs', './var/test-storage', config.publicBaseUrl);
  const app = buildApp({ db, storage, config, logger: false, proxy: options.proxy });
  await app.ready();
  return {
    app,
    db,
    config,
    close: async () => {
      await app.close();
      await db.close();
    },
  };
}

export async function resetDb(db: Db): Promise<void> {
  await db.query(
    `TRUNCATE TABLE ingest_event, thumbnail_job, template_version, audit_log,
                    api_key, admin_session, email_template RESTART IDENTITY CASCADE`,
  );
}

export async function createApiKey(
  db: Db,
  sourceAgent = 'copy-agent',
  options: { scopes?: string[]; status?: 'active' | 'revoked' } = {},
): Promise<string> {
  const generated = generateApiKey();
  const scopes = options.scopes ?? ['templates:write'];
  const status = options.status ?? 'active';
  await db.query(
    `INSERT INTO api_key (source_agent, key_prefix, key_hash, scopes, status)
     VALUES ($1, $2, $3, $4::text[], $5)`,
    [sourceAgent, generated.prefix, generated.hash, scopes, status],
  );
  return generated.raw;
}

export interface PublishPayload {
  slug: string;
  name: string;
  description?: string;
  category?: string;
  tags?: string[];
  subject: string;
  preheader?: string;
  html: string;
  plain_text?: string | null;
  variables?: Array<{ name: string; required?: boolean; example?: unknown }>;
}

export function payload(overrides: Partial<PublishPayload> = {}): PublishPayload {
  return {
    slug: 'welcome-email',
    name: 'Welcome Email',
    description: 'Sent immediately after signup.',
    category: 'welcome',
    tags: ['onboarding', 'signup'],
    subject: 'Welcome to {{product}}!',
    preheader: 'Your account is ready',
    html: '<!doctype html><html><body><h1>Welcome, {{firstName}}</h1></body></html>',
    plain_text: 'Welcome, {{firstName}}!',
    variables: [
      { name: 'product', required: true, example: 'Acme' },
      { name: 'firstName', required: false, example: 'Ada' },
    ],
    ...overrides,
  };
}

export async function publish(
  app: FastifyInstance,
  apiKey: string,
  body: PublishPayload,
  idempotencyKey: string = randomUUID(),
) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/templates',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'idempotency-key': idempotencyKey,
    },
    payload: JSON.stringify(body),
  });
}

export async function loginAdmin(app: FastifyInstance): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
  });
  if (response.statusCode !== 200) {
    throw new Error(`Admin login failed: ${response.statusCode} ${response.body}`);
  }
  const raw = response.headers['set-cookie'];
  const setCookie = Array.isArray(raw) ? raw[0] : raw;
  if (!setCookie) throw new Error('Login response had no Set-Cookie header');
  const cookie = setCookie.split(';')[0];
  if (!cookie) throw new Error('Could not extract admin cookie');
  return cookie;
}
