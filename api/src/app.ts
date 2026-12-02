import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import cookie from '@fastify/cookie';
import { randomUUID } from 'node:crypto';
import { createDb, type Db } from './db.js';
import { createStorage, type StorageDriver } from './storage/index.js';
import { RateLimiter, registerAuthRoutes } from './auth.js';
import { registerTemplateRoutes } from './routes/templates.js';
import { registerHealthRoutes } from './routes/health.js';
import { ApiError, errorEnvelope, type ErrorCode } from './errors.js';

export interface AppConfig {
  adminPassword: string;
  sessionSecret: string;
  storageDriver: 'fs' | 's3';
  storageDir: string;
  publicBaseUrl: string;
  appVersion: string;
  host: string;
  port: number;
  logLevel: string;
  thumbnails: 'on' | 'off';
}

export interface AppDeps {
  db: Db;
  storage: StorageDriver;
  config: AppConfig;
  limiter: RateLimiter;
}

declare module 'fastify' {
  interface FastifyInstance {
    appDeps: AppDeps;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    adminPassword: env.ADMIN_PASSWORD ?? 'admin-dev-password',
    sessionSecret: env.SESSION_SECRET ?? 'dev-only-session-secret-change-me-please',
    storageDriver: env.STORAGE_DRIVER === 's3' ? 's3' : 'fs',
    storageDir: env.STORAGE_DIR ?? './var/storage',
    publicBaseUrl: env.PUBLIC_BASE_URL ?? 'http://127.0.0.1:3000/assets',
    appVersion: env.APP_VERSION ?? '1.0.0',
    host: env.HOST ?? '127.0.0.1',
    port: Number.parseInt(env.PORT ?? '3000', 10),
    logLevel: env.LOG_LEVEL ?? 'info',
    thumbnails: env.THUMBNAILS === 'on' ? 'on' : 'off',
  };
}

export interface BuildAppOptions {
  db?: Db;
  storage?: StorageDriver;
  config?: AppConfig;
  logger?: boolean;
}

function statusToCode(status: number): ErrorCode {
  if (status === 413) return 'payload_too_large';
  if (status === 415) return 'unsupported_media_type';
  if (status === 404) return 'not_found';
  if (status === 405) return 'method_not_allowed';
  if (status === 429) return 'rate_limited';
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
  if (status === 503) return 'A dependency is unavailable.';
  if (status >= 400 && status < 500) return 'The request could not be processed.';
  return 'Internal server error.';
}

function hasValidation(error: FastifyError): boolean {
  return Array.isArray((error as { validation?: unknown }).validation);
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const config = options.config ?? loadConfig();
  const ownsDb = options.db === undefined;
  const db = options.db ?? createDb();
  const storage =
    options.storage ??
    createStorage(config.storageDriver, config.storageDir, config.publicBaseUrl);
  const deps: AppDeps = { db, storage, config, limiter: new RateLimiter() };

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

  app.decorate('appDeps', deps);
  app.register(cookie, { secret: config.sessionSecret });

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

  app.addHook('onClose', async () => {
    if (ownsDb) await db.close();
  });

  return app;
}
