import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createDb, type Db } from './db.js';
import {
  createStorage,
  type S3StorageConfig,
  type StorageDriver,
} from './storage/index.js';
import { RateLimiter, registerAuthRoutes } from './auth.js';
import { registerTemplateRoutes } from './routes/templates.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerProxyRoutes, type ProxyRouteOptions } from './proxy.js';
import { registerMediaRoutes } from './media.js';
import { ApiError, errorEnvelope, type ErrorCode } from './errors.js';

export interface AppConfig {
  adminPassword: string;
  sessionSecret: string;
  isProduction: boolean;
  storageDriver: 'fs' | 's3';
  storageDir: string;
  /** Public origin for stored assets (always ends in `/media`). */
  publicBaseUrl: string;
  /**
   * P3-BUG-5: origin of the web app, used to build a template's public *page*
   * URL (`<webBaseUrl>/t/<slug>`). Never derived from `publicBaseUrl`: a page is
   * a SPA route, not a storage key. No trailing slash.
   */
  webBaseUrl: string;
  /** S3 driver settings; null unless any `S3_*` variable is set. */
  s3: S3StorageConfig | null;
  /** Public CDN origin used for `publicUrl()` when set (spec §9.1). */
  cdnBaseUrl: string | null;
  /** Thumbnail worker poll interval (`WORKER_POLL_MS`, default 2 s). */
  workerPollMs: number;
  appVersion: string;
  host: string;
  port: number;
  logLevel: string;
  thumbnails: 'on' | 'off';
  /**
   * ADR 0004 D1: `http:` image URLs are refused unless this is on, and it is
   * forced off in production regardless of the environment variable.
   */
  allowInsecureProxy: boolean;
  /** M2: trust `X-Forwarded-For` from the single Caddy hop. Default false. */
  trustProxy: boolean;
  /** M1: image-proxy limits (all overridable from env with these defaults). */
  proxyRateLimitPerMinute: number;
  proxyMaxConcurrency: number;
  proxyMemoMaxEntries: number;
  proxyMemoTtlMs: number;
  proxyCacheWritesPerMinute: number;
  /** M2: global login-failure ceiling per 15 minutes (per-IP stays at 5). */
  loginGlobalLimit: number;
}

export interface AppDeps {
  db: Db;
  storage: StorageDriver;
  config: AppConfig;
  limiter: RateLimiter;
  /** Failures-only limiter for POST /auth/login (5 per 15 minutes per IP). */
  loginLimiter: RateLimiter;
  /** M2: global login-failure ceiling so one IP cannot lock everyone out. */
  loginGlobalLimiter: RateLimiter;
}

declare module 'fastify' {
  interface FastifyInstance {
    appDeps: AppDeps;
  }
}

// The literals that have been published in this repository. They are always
// rejected, even if `.env.example` is later edited to say something else.
const PUBLISHED_CREDENTIALS = new Set([
  'admin-dev-password',
  'dev-only-session-secret-change-me-please',
]);

function exampleEnvPaths(): string[] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return [
    path.resolve(here, '..', '..', '.env.example'), // repo root, from api/src
    path.resolve(process.cwd(), '.env.example'),
    path.resolve(process.cwd(), '..', '.env.example'),
  ];
}

/** Values an operator could have copied from `.env.example` and never changed. */
function shippedCredentialValues(): Set<string> {
  const values = new Set(PUBLISHED_CREDENTIALS);
  for (const file of exampleEnvPaths()) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = dotenv.parse(fs.readFileSync(file));
      for (const name of ['ADMIN_PASSWORD', 'SESSION_SECRET']) {
        const value = parsed[name]?.trim();
        if (value) values.add(value);
      }
      break;
    } catch {
      // A missing/unreadable example file must not stop the app; the built-in
      // deny list above still covers the published values.
    }
  }
  return values;
}

/**
 * SECURITY H2 / ADR 0003 D3: credentials fail closed in every environment. No
 * password or session secret is ever inferred from code, and a value copied from
 * `.env.example` is refused rather than accepted silently.
 */
function requireSecret(env: NodeJS.ProcessEnv, name: string, shipped: Set<string>): string {
  const value = (env[name] ?? '').trim();
  if (value.length === 0) {
    throw new Error(`${name} is required. Set it to a unique value of at least 12 characters.`);
  }
  if (value.length < 12) {
    throw new Error(`${name} must be at least 12 characters long.`);
  }
  if (shipped.has(value)) {
    throw new Error(
      `${name} is set to a value published in .env.example. ` +
        'Choose a unique value of at least 12 characters before starting.',
    );
  }
  return value;
}

/**
 * Reads the S3 driver settings from the environment. Returns null when no S3
 * variable is set at all, so an `fs` deployment has no half-configured object.
 *
 * `S3_ENDPOINT` + `S3_FORCE_PATH_STYLE` are for MinIO/R2; on AWS both can be
 * omitted. Credentials are optional so an instance-role can supply them.
 */
export function loadS3Config(env: NodeJS.ProcessEnv = process.env): S3StorageConfig | null {
  const bucket = env.S3_BUCKET?.trim();
  const endpoint = env.S3_ENDPOINT?.trim() || null;
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim() ?? '';
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY ?? '';
  const region = env.S3_REGION?.trim() || 'us-east-1';
  const cdnBaseUrl = env.CDN_BASE_URL?.trim() || null;

  if (!bucket && !endpoint && !accessKeyId && !secretAccessKey && !cdnBaseUrl) {
    return null;
  }

  return {
    region,
    bucket: bucket ?? '',
    endpoint,
    accessKeyId,
    secretAccessKey,
    forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
    cdnBaseUrl,
  };
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * P3-BUG-5: a template's public page is a web route (`/t/<slug>`), not a
 * storage path, so it gets its own origin instead of being derived from
 * `PUBLIC_BASE_URL` (which points at `/media`). Required in production; dev
 * falls back to the Vite server so `pnpm dev` needs no extra variable.
 */
export function resolveWebBaseUrl(env: NodeJS.ProcessEnv, isProduction: boolean): string {
  const raw = (env.WEB_BASE_URL ?? '').trim().replace(/\/+$/, '');
  if (raw.length === 0) {
    if (isProduction) {
      throw new Error(
        'WEB_BASE_URL is required in production. Set it to the web app origin, e.g. https://gallery.example.com.',
      );
    }
    return 'http://127.0.0.1:5173';
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('WEB_BASE_URL must be an absolute http(s) URL, e.g. https://gallery.example.com.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('WEB_BASE_URL must use http or https.');
  }
  return raw;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const shipped = shippedCredentialValues();
  const isProduction = env.NODE_ENV === 'production';
  return {
    adminPassword: requireSecret(env, 'ADMIN_PASSWORD', shipped),
    sessionSecret: requireSecret(env, 'SESSION_SECRET', shipped),
    isProduction,
    storageDriver: env.STORAGE_DRIVER === 's3' ? 's3' : 'fs',
    storageDir: env.STORAGE_DIR ?? './var/storage',
    // P3-BUG-2: stored assets are public under the API's /media prefix. `/assets`
    // belongs to the SPA build and can never resolve a storage key.
    publicBaseUrl: env.PUBLIC_BASE_URL ?? 'http://127.0.0.1:3000/media',
    // P3-BUG-5: template pages are SPA routes, so they use their own origin.
    webBaseUrl: resolveWebBaseUrl(env, isProduction),
    s3: loadS3Config(env),
    cdnBaseUrl: env.CDN_BASE_URL?.trim() || null,
    workerPollMs: positiveInt(env.WORKER_POLL_MS, 2000),
    appVersion: env.APP_VERSION ?? '1.0.0',
    host: env.HOST ?? '127.0.0.1',
    port: Number.parseInt(env.PORT ?? '3000', 10),
    logLevel: env.LOG_LEVEL ?? 'info',
    thumbnails: env.THUMBNAILS === 'on' ? 'on' : 'off',
    // ADR 0004 D1: http is a local-dev convenience only. Production ignores it.
    allowInsecureProxy: !isProduction && env.ALLOW_INSECURE_PROXY === 'true',
    // M2: behind Caddy every socket peer is the proxy, so the login bucket is
    // shared unless the proxy-supplied client address is trusted. Off by default
    // (a client could otherwise spoof its own bucket); required behind Caddy.
    trustProxy: env.TRUST_PROXY === 'true',
    // M1: image-proxy limits. Sane defaults; documented in .env.example.
    proxyRateLimitPerMinute: positiveInt(env.PROXY_RATE_LIMIT_PER_MINUTE, 60),
    proxyMaxConcurrency: positiveInt(env.PROXY_MAX_CONCURRENCY, 8),
    proxyMemoMaxEntries: positiveInt(env.PROXY_MEMO_MAX_ENTRIES, 500),
    proxyMemoTtlMs: positiveInt(env.PROXY_MEMO_TTL_MS, 5 * 60_000),
    proxyCacheWritesPerMinute: positiveInt(env.PROXY_CACHE_WRITES_PER_MINUTE, 60),
    loginGlobalLimit: positiveInt(env.LOGIN_GLOBAL_LIMIT_FAILURES, 50),
  };
}

export interface BuildAppOptions {
  db?: Db;
  storage?: StorageDriver;
  config?: AppConfig;
  logger?: boolean;
  /** Injectable image-proxy hop (tests pass stubs; production uses fetch + DNS). */
  proxy?: ProxyRouteOptions;
}

function statusToCode(status: number): ErrorCode {
  if (status === 413) return 'payload_too_large';
  if (status === 415) return 'unsupported_media_type';
  if (status === 404) return 'not_found';
  if (status === 405) return 'method_not_allowed';
  if (status === 429) return 'rate_limited';
  if (status === 502) return 'bad_gateway';
  if (status === 504) return 'gateway_timeout';
  if (status === 503) return 'service_unavailable';
  if (status >= 400 && status < 500) return 'invalid_request';
  return 'internal';
}

function statusToMessage(status: number): string {
  if (status === 413) return 'Request body exceeds the 1 MB limit.';
  if (status === 415) return 'Content-Type must be application/json.';
  if (status === 404) return 'Resource not found.';
  if (status === 405) return 'Method not allowed for this path.';
  if (status === 429) return 'Rate limit exceeded.';
  if (status === 502) return 'An upstream dependency returned an invalid response.';
  if (status === 504) return 'An upstream dependency timed out.';
  if (status === 503) return 'A dependency is unavailable.';
  if (status >= 400 && status < 500) return 'The request could not be processed.';
  return 'Internal server error.';
}

function hasValidation(error: FastifyError): boolean {
  return Array.isArray((error as { validation?: unknown }).validation);
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const config = options.config ?? loadConfig();
  const serverOptions: FastifyServerOptions = {
    logger: options.logger === true ? { level: config.logLevel } : false,
    bodyLimit: 1024 * 1024,
    genReqId: (req): string => {
      const header = req.headers['x-request-id'];
      if (typeof header === 'string' && header.length > 0 && header.length <= 200) {
        return header;
      }
      return `req_${randomUUID()}`;
    },
  };
  const app = Fastify(serverOptions);

  const ownsDb = options.db === undefined;
  // BUG-7: hand the pool the Fastify logger so a lost backend is visible on the
  // structured log instead of crashing the process.
  const db = options.db ?? createDb(undefined, app.log);
  const storage =
    options.storage ??
    createStorage(config.storageDriver, config.storageDir, config.publicBaseUrl, {
      s3: config.s3 ?? undefined,
    });
  const deps: AppDeps = {
    db,
    storage,
    config,
    limiter: new RateLimiter(),
    loginLimiter: new RateLimiter(5, 15 * 60_000),
    // M2: high enough that a single operator never trips it; it only caps a
    // distributed brute force. Never reset on success.
    loginGlobalLimiter: new RateLimiter(config.loginGlobalLimit, 15 * 60_000),
  };

  app.decorate('appDeps', deps);
  app.register(cookie, { secret: config.sessionSecret });

  // SECURITY M3. The API only serves JSON, so helmet's document CSP is disabled
  // (`contentSecurityPolicy: false`); frame protection is sent both as
  // `X-Frame-Options: DENY` and as the single `frame-ancestors 'none'` directive
  // below. The SPA carries the full CSP — see web/vite.config.ts,
  // web/public/_headers and docs/deploy/security-headers.md.
  app.register(helmet, {
    contentSecurityPolicy: false,
    noSniff: true,
    referrerPolicy: { policy: 'no-referrer' },
    frameguard: { action: 'deny' },
    hsts: config.isProduction ? { maxAge: 15552000, includeSubDomains: true } : false,
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    // H1: asset routes set their own sandbox CSP; never clobber it with the
    // API's frame-ancestors policy.
    if (!reply.hasHeader('content-security-policy')) {
      reply.header('content-security-policy', "frame-ancestors 'none'");
    }
    return payload;
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof ApiError) {
      return reply
        .status(error.statusCode)
        .send(errorEnvelope(error.code, error.message, request.id, error.details));
    }
    const status = typeof error.statusCode === 'number' ? error.statusCode : 500;
    if (hasValidation(error)) {
      return reply.status(400).send(
        errorEnvelope('invalid_request', 'Request body failed validation.', request.id, {
          reason: error.message,
        }),
      );
    }
    if (status >= 500) {
      request.log.error({ err: error }, 'unhandled error');
    }
    return reply
      .status(status)
      .send(errorEnvelope(statusToCode(status), statusToMessage(status), request.id));
  });

  app.setNotFoundHandler((request, reply) => {
    return reply
      .status(404)
      .send(
        errorEnvelope(
          'not_found',
          `No route for ${request.method} ${request.url}.`,
          request.id,
        ),
      );
  });

  registerHealthRoutes(app, deps);
  registerAuthRoutes(app, deps);
  registerTemplateRoutes(app, deps);
  // §8.3 — the only outbound fetch path; guards live in proxy.ts.
  registerProxyRoutes(app, deps, options.proxy ?? {});
  // P3-BUG-2 — public read route for stored assets (`PUBLIC_BASE_URL=/media`).
  registerMediaRoutes(app, deps);

  app.addHook('onClose', async () => {
    if (ownsDb) await db.close();
  });

  return app;
}
