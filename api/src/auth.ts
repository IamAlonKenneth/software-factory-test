import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import type { AppDeps } from './app.js';
import { ApiError } from './errors.js';

export const API_KEY_HEADER = 'x-api-key';
export const ADMIN_COOKIE = 'tg_admin';
export const WRITE_SCOPE = 'templates:write';

export interface ApiKeyRow {
  id: string;
  source_agent: string;
  key_prefix: string;
  key_hash: string;
  scopes: string[];
  status: 'active' | 'revoked';
}

export interface GeneratedApiKey {
  raw: string;
  prefix: string;
  hash: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    apiKey?: ApiKeyRow;
    isAdmin?: boolean;
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generateApiKey(): GeneratedApiKey {
  const raw = `tg_${randomBytes(32).toString('base64url')}`;
  return { raw, prefix: raw.slice(3, 11), hash: sha256Hex(raw) };
}

export function apiKeyOf(request: FastifyRequest): string | undefined {
  const value = request.headers[API_KEY_HEADER];
  if (typeof value === 'string' && value.length > 0) return value;
  return undefined;
}

/** Resolves X-Api-Key to its active row, or throws the §6.3 auth error. */
export async function authenticateApiKey(db: Db, raw: string): Promise<ApiKeyRow> {
  const { rows } = await db.query<ApiKeyRow>(
    `SELECT id, source_agent, key_prefix, key_hash, scopes, status
       FROM api_key WHERE key_hash = $1`,
    [sha256Hex(raw)],
  );
  const row = rows[0];
  if (!row) throw new ApiError('unauthenticated', 401, 'Missing or unknown API key.');
  if (row.status !== 'active') {
    throw new ApiError('invalid_api_key', 401, 'API key has been revoked.');
  }
  if (!row.scopes.includes(WRITE_SCOPE)) {
    throw new ApiError('forbidden', 403, `API key lacks the ${WRITE_SCOPE} scope.`);
  }
  await db.query('UPDATE api_key SET last_used_at = now() WHERE id = $1', [row.id]);
  return row;
}

/** preHandler for agent write endpoints. */
export async function requireApiKey(
  this: FastifyInstance,
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  const raw = apiKeyOf(request);
  if (!raw) throw new ApiError('unauthenticated', 401, 'X-Api-Key header is required.');
  const db = this.appDeps.db;
  request.apiKey = await authenticateApiKey(db, raw);
}

export function isAdminSession(request: FastifyRequest): boolean {
  const signed = request.cookies?.[ADMIN_COOKIE];
  if (!signed) return false;
  const result = request.unsignCookie(signed);
  return result.valid === true && result.value === 'admin';
}

/**
 * preHandler for admin-only routes. Missing/invalid session is 401, except when a
 * valid agent API key is presented (an authenticated non-admin) which is 403.
 */
export async function requireAdmin(
  this: FastifyInstance,
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  if (isAdminSession(request)) {
    request.isAdmin = true;
    return;
  }
  const raw = apiKeyOf(request);
  if (raw) {
    try {
      await authenticateApiKey(this.appDeps.db, raw);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw error;
    }
    throw new ApiError('forbidden', 403, 'Admin session required for this operation.');
  }
  throw new ApiError('unauthenticated', 401, 'Admin session required.');
}

interface FixedWindow {
  count: number;
  reset: number;
}

/** In-memory per-process limiter (v1; shared counter is the §11 upgrade). */
export class RateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly windows = new Map<string, FixedWindow>();

  constructor(limit = 60, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  consume(key: string): { allowed: boolean; limit: number; remaining: number; reset: number } {
    const now = Date.now();
    const current = this.windows.get(key);
    const entry =
      current && current.reset > now
        ? current
        : { count: 0, reset: Math.ceil((now + this.windowMs) / 1000) };
    entry.count += 1;
    this.windows.set(key, entry);
    return {
      allowed: entry.count <= this.limit,
      limit: this.limit,
      remaining: Math.max(0, this.limit - entry.count),
      reset: entry.reset,
    };
  }
}

export function applyRateLimitHeaders(
  reply: FastifyReply,
  result: { limit: number; remaining: number; reset: number },
): void {
  reply.header('x-ratelimit-limit', String(result.limit));
  reply.header('x-ratelimit-remaining', String(result.remaining));
  reply.header('x-ratelimit-reset', String(result.reset));
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

interface LoginBody {
  password: string;
}

interface CreateKeyBody {
  source_agent: string;
}

export function registerAuthRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.post<{ Body: LoginBody }>(
    '/api/v1/auth/login',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['password'],
          properties: { password: { type: 'string', minLength: 1, maxLength: 512 } },
        },
      },
    },
    async (request, reply) => {
      const expected = deps.config.adminPassword;
      const given = request.body.password;
      if (!expected || !safeEqual(sha256Hex(given), sha256Hex(expected))) {
        throw new ApiError('unauthenticated', 401, 'Invalid admin password.');
      }
      reply.setCookie(ADMIN_COOKIE, 'admin', {
        signed: true,
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 24 * 60 * 60,
        secure: false,
      });
      return reply.send({ ok: true });
    },
  );

  app.post('/api/v1/auth/logout', async (_request, reply) => {
    reply.clearCookie(ADMIN_COOKIE, { path: '/' });
    return reply.send({ ok: true });
  });

  // Mint an additional agent key. Raw key is returned exactly once.
  app.post<{ Body: CreateKeyBody }>(
    '/api/v1/keys',
    {
      preHandler: requireAdmin,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['source_agent'],
          properties: {
            source_agent: { type: 'string', minLength: 1, maxLength: 100 },
          },
        },
      },
    },
    async (request, reply) => {
      const generated = generateApiKey();
      const { rows } = await deps.db.query<ApiKeyRow>(
        `INSERT INTO api_key (source_agent, key_prefix, key_hash)
         VALUES ($1, $2, $3)
         RETURNING id, source_agent, key_prefix, key_hash, scopes, status`,
        [request.body.source_agent, generated.prefix, generated.hash],
      );
      const row = rows[0];
      await deps.db.query(
        `INSERT INTO audit_log (actor, action, target, detail)
         VALUES ('admin', 'api_key.created', $1, $2::jsonb)`,
        [generated.prefix, JSON.stringify({ source_agent: row.source_agent })],
      );
      return reply.status(201).send({
        id: row.id,
        source_agent: row.source_agent,
        key_prefix: row.key_prefix,
        api_key: generated.raw,
        scopes: row.scopes,
        status: row.status,
      });
    },
  );
}
