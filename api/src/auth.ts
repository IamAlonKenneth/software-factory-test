import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import type { AppDeps } from './app.js';
import { requestClientAddress } from './clientAddress.js';
import { ApiError } from './errors.js';

export const API_KEY_HEADER = 'x-api-key';
export const ADMIN_COOKIE = 'tg_admin';
export const WRITE_SCOPE = 'templates:write';
export const ADMIN_SESSION_TTL_SECONDS = 24 * 60 * 60;

/** SECURITY M2: browsers only accept `__Host-` cookies with Secure + Path=/ + no Domain. */
export function adminCookieName(isProduction: boolean): string {
  return isProduction ? `__Host-${ADMIN_COOKIE}` : ADMIN_COOKIE;
}

export interface ApiKeyRow {
  id: string;
  source_agent: string;
  key_prefix: string;
  key_hash: string;
  scopes: string[];
  status: 'active' | 'revoked';
}

interface AdminSessionRow {
  id: string;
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
    adminSessionId?: string;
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

/**
 * SECURITY M1: the cookie carries a random 128-bit session id, and every request
 * re-checks the server-side row. Logout revokes the row, so a captured cookie
 * stops working immediately instead of surviving until its Max-Age.
 */
async function liveAdminSession(
  deps: AppDeps,
  request: FastifyRequest,
): Promise<AdminSessionRow | null> {
  const signed = request.cookies?.[adminCookieName(deps.config.isProduction)];
  if (!signed) return null;
  const result = request.unsignCookie(signed);
  if (result.valid !== true || !result.value) return null;
  const { rows } = await deps.db.query<AdminSessionRow>(
    `SELECT id FROM admin_session
      WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [result.value],
  );
  return rows[0] ?? null;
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

/**
 * preHandler for admin-only routes. Missing/invalid/revoked session is 401,
 * except when a valid agent API key is presented (an authenticated non-admin)
 * which is 403.
 */
export async function requireAdmin(
  this: FastifyInstance,
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  const session = await liveAdminSession(this.appDeps, request);
  if (session) {
    request.isAdmin = true;
    request.adminSessionId = session.id;
    return;
  }
  const raw = apiKeyOf(request);
  if (raw) {
    await authenticateApiKey(this.appDeps.db, raw);
    throw new ApiError('forbidden', 403, 'Admin session required for this operation.');
  }
  throw new ApiError('unauthenticated', 401, 'Admin session required.');
}

interface FixedWindow {
  count: number;
  /** Window end in epoch milliseconds (internal only; headers expose seconds). */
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

  /** Number of events counted in the current window (0 once it has expired). */
  count(key: string): number {
    const current = this.windows.get(key);
    if (!current || current.reset <= Date.now()) return 0;
    return current.count;
  }

  isBlocked(key: string): boolean {
    return this.count(key) >= this.limit;
  }

  reset(key: string): void {
    this.windows.delete(key);
  }

  snapshot(key: string): { limit: number; remaining: number; reset: number } {
    const now = Date.now();
    const current = this.windows.get(key);
    const resetMs =
      current && current.reset > now ? current.reset : now + this.windowMs;
    return {
      limit: this.limit,
      remaining: Math.max(0, this.limit - this.count(key)),
      reset: Math.ceil(resetMs / 1000),
    };
  }

  consume(key: string): { allowed: boolean; limit: number; remaining: number; reset: number } {
    const now = Date.now();
    const current = this.windows.get(key);
    const entry =
      current && current.reset > now
        ? current
        : { count: 0, reset: now + this.windowMs };
    entry.count += 1;
    this.windows.set(key, entry);
    return {
      allowed: entry.count <= this.limit,
      limit: this.limit,
      remaining: Math.max(0, this.limit - entry.count),
      reset: Math.ceil(entry.reset / 1000),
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

interface KeyListItem {
  id: string;
  source_agent: string;
  key_prefix: string;
  status: 'active' | 'revoked';
  created_at: Date;
  last_used_at: Date | null;
}

/** Postgres UUID literal guard: an id that cannot exist is a 404, never a 500. */
const UUID_LITERAL =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Per-IP bucket (unchanged: 5 failures / 15 min). */
export const LOGIN_FAILURE_LIMIT = 5;
/** M2: process-wide ceiling, high enough not to lock a single operator out. */
export const LOGIN_GLOBAL_KEY = 'login:global';

export function registerAuthRoutes(app: FastifyInstance, deps: AppDeps): void {
  const cookieName = adminCookieName(deps.config.isProduction);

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
      const clientIp = requestClientAddress(request, deps.config.trustProxy);
      const limitKey = `login:${clientIp}`;

      // SECURITY H2 + M2: five failures per client per 15 minutes, plus a global
      // ceiling. Behind Caddy, TRUST_PROXY=true makes the per-client bucket real
      // again (the right-most X-Forwarded-For hop); the global ceiling stays high
      // enough that a single operator is never locked out by it.
      const blocked =
        deps.loginLimiter.isBlocked(limitKey) ||
        deps.loginGlobalLimiter.isBlocked(LOGIN_GLOBAL_KEY);
      if (blocked) {
        applyRateLimitHeaders(reply, deps.loginLimiter.snapshot(limitKey));
        throw new ApiError(
          'rate_limited',
          429,
          'Too many failed login attempts. Try again in 15 minutes.',
        );
      }

      const expected = deps.config.adminPassword;
      const given = request.body.password;
      if (!expected || !safeEqual(sha256Hex(given), sha256Hex(expected))) {
        const perIp = deps.loginLimiter.consume(limitKey);
        deps.loginGlobalLimiter.consume(LOGIN_GLOBAL_KEY);
        applyRateLimitHeaders(reply, perIp);
        throw new ApiError('unauthenticated', 401, 'Invalid admin password.');
      }

      deps.loginLimiter.reset(limitKey);
      const sessionId = randomBytes(16).toString('hex');
      await deps.db.query(
        `INSERT INTO admin_session (id, expires_at, ip_hash)
         VALUES ($1, now() + ($2 || ' seconds')::interval, $3)`,
        [sessionId, String(ADMIN_SESSION_TTL_SECONDS), sha256Hex(clientIp)],
      );

      reply.setCookie(cookieName, sessionId, {
        signed: true,
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: ADMIN_SESSION_TTL_SECONDS,
        secure: deps.config.isProduction,
      });
      return reply.send({ ok: true });
    },
  );

  app.post('/api/v1/auth/logout', async (request, reply) => {
    const signed = request.cookies?.[cookieName];
    if (signed) {
      const result = request.unsignCookie(signed);
      if (result.valid === true && result.value) {
        await deps.db.query(
          `UPDATE admin_session SET revoked_at = now()
            WHERE id = $1 AND revoked_at IS NULL`,
          [result.value],
        );
      }
    }
    reply.clearCookie(cookieName, {
      path: '/',
      secure: deps.config.isProduction,
      httpOnly: true,
      sameSite: 'lax',
    });
    return reply.send({ ok: true });
  });

  // M5: list keys for the admin UI. Never returns key_hash or the raw key.
  app.get('/api/v1/keys', { preHandler: requireAdmin }, async (_request, reply) => {
    const { rows } = await deps.db.query<KeyListItem>(
      `SELECT id, source_agent, key_prefix, status, created_at, last_used_at
         FROM api_key
        ORDER BY created_at DESC, id DESC`,
    );
    return reply.send({ data: rows });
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

  // M5: revoke a key. Admin-session only; idempotent, so a retried revoke still
  // returns 204 and does not append a second audit row.
  app.delete<{ Params: { id: string } }>(
    '/api/v1/keys/:id',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { id } = request.params;
      if (!UUID_LITERAL.test(id)) {
        throw new ApiError('not_found', 404, `No API key with id '${id}'.`);
      }

      const revoked = await deps.db.query<{
        id: string;
        source_agent: string;
        key_prefix: string;
      }>(
        `UPDATE api_key
            SET status = 'revoked', revoked_at = COALESCE(revoked_at, now())
          WHERE id = $1::uuid AND status = 'active'
          RETURNING id, source_agent, key_prefix`,
        [id],
      );

      if ((revoked.rowCount ?? 0) === 0) {
        const existing = await deps.db.query('SELECT 1 FROM api_key WHERE id = $1::uuid', [id]);
        if ((existing.rowCount ?? 0) === 0) {
          throw new ApiError('not_found', 404, `No API key with id '${id}'.`);
        }
        // Already revoked: idempotent success.
        return reply.status(204).send();
      }

      const row = revoked.rows[0]!;
      await deps.db.query(
        `INSERT INTO audit_log (actor, action, target, detail)
         VALUES ('admin', 'api_key.revoked', $1, $2::jsonb)`,
        [row.key_prefix, JSON.stringify({ id: row.id, source_agent: row.source_agent })],
      );
      return reply.status(204).send();
    },
  );
}
