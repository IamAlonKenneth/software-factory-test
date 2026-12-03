import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { isUniqueViolation, withTransaction, type Db } from '../db.js';
import type { AppDeps } from '../app.js';
import { renderDetail, type VersionRow } from './detail.js';
import { ApiError } from '../errors.js';
import { sanitizePreviewHtml } from '../preview.js';
import {
  applyRateLimitHeaders,
  requireAdmin,
  requireApiKey,
  type ApiKeyRow,
} from '../auth.js';

interface Variable {
  name: string;
  required?: boolean;
  example?: unknown;
}

interface PublishBody {
  slug: string;
  name: string;
  description?: string;
  category?: string;
  tags?: string[];
  subject: string;
  preheader?: string;
  html: string;
  plain_text?: string | null;
  variables?: Variable[];
}

interface TemplateRow {
  id: string;
  tenant_id: string;
  owner_id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  status: 'draft' | 'active' | 'archived';
  current_version_id: string | null;
  source_agent: string;
  created_at: Date;
  updated_at: Date;
}

interface IngestEventRow {
  template_id: string;
  version_id: string | null;
  slug: string;
  status: TemplateRow['status'];
  version: number | null;
  thumbnail_url: string | null;
  content_hash: string | null;
}

interface IngestResponseBody {
  template_id: string;
  slug: string;
  version: number;
  url: string;
  thumbnail_url: string | null;
  status: TemplateRow['status'];
  replayed: boolean;
  content_hash: string;
}

interface IngestOutcome {
  statusCode: number;
  body: IngestResponseBody;
}

const SLUG_PATTERN = '^[a-z0-9][a-z0-9-]{0,63}[a-z0-9]$';
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/**
 * §13.4 (D4 reconciliation): the producer SDK sends the deterministic
 * `Idempotency-Key = hex(sha256(html + "\n" + subject))` — the same bytes as
 * `content_hash` (§7.3). Accepting only UUID v4 here would 400 every
 * spec-compliant publish, so a 64-hex digest is valid too. Normalised to
 * lowercase so case variants collapse onto the same key.
 */
const CONTENT_HASH_KEY = /^[0-9a-f]{64}$/i;

const PUBLISH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['slug', 'name', 'subject', 'html'],
  properties: {
    slug: { type: 'string', pattern: SLUG_PATTERN },
    name: { type: 'string', minLength: 1, maxLength: 200 },
    description: { type: 'string', maxLength: 2000 },
    category: { type: 'string', maxLength: 64 },
    tags: {
      type: 'array',
      items: { type: 'string', maxLength: 40 },
    },
    subject: { type: 'string', minLength: 1 },
    preheader: { type: 'string' },
    html: { type: 'string', minLength: 1 },
    plain_text: { type: ['string', 'null'] },
    variables: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: {
            type: 'string',
            pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
            maxLength: 64,
          },
          required: { type: 'boolean' },
          example: {},
        },
      },
    },
  },
} as const;

// QA BUG-1: field caps are enforced here, not in the JSON Schema, so an
// over-limit field maps to 413 payload_too_large instead of Fastify's 400.
const MAX_HTML_BYTES = 524288;
const MAX_SUBJECT_CHARS = 200;
const MAX_PREHEADER_CHARS = 200;
const MAX_TAGS = 20;
const MAX_VARIABLES = 50;

function tooLarge(field: string, limit: number): never {
  throw new ApiError(
    'payload_too_large',
    413,
    `Field '${field}' exceeds its ${limit}-character limit.`,
    { field, limit },
  );
}

export function assertPayloadCaps(body: PublishBody): void {
  if (body.html.length > MAX_HTML_BYTES) tooLarge('html', MAX_HTML_BYTES);
  if ((body.plain_text ?? '').length > MAX_HTML_BYTES) tooLarge('plain_text', MAX_HTML_BYTES);
  if (body.subject.length > MAX_SUBJECT_CHARS) tooLarge('subject', MAX_SUBJECT_CHARS);
  if ((body.preheader ?? '').length > MAX_PREHEADER_CHARS) {
    tooLarge('preheader', MAX_PREHEADER_CHARS);
  }
  if ((body.tags ?? []).length > MAX_TAGS) tooLarge('tags', MAX_TAGS);
  if ((body.variables ?? []).length > MAX_VARIABLES) tooLarge('variables', MAX_VARIABLES);
}

const TEMPLATE_STATUSES: TemplateRow['status'][] = ['draft', 'active', 'archived'];

/**
 * QA BUG-2 / ADR 0003 D1: the gallery defaults to active + draft so a first
 * publish (which lands as draft) is visible. `status` accepts repeated values
 * (`?status=active&status=draft`); archived stays opt-in.
 */
function parseStatusFilter(value: unknown): TemplateRow['status'][] {
  const raw = toArray(value);
  if (raw.length === 0) return ['active', 'draft'];
  const statuses = raw
    .flatMap((entry) => entry.split(','))
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const status of statuses) {
    if (!TEMPLATE_STATUSES.includes(status as TemplateRow['status'])) {
      throw new ApiError('invalid_request', 400, 'Unknown status filter.', { field: 'status' });
    }
  }
  return Array.from(new Set(statuses)) as TemplateRow['status'][];
}

export function contentHash(html: string, subject: string): string {
  return createHash('sha256').update(`${html}\n${subject}`, 'utf8').digest('hex');
}

function iso(value: Date | string | null): string | null {
  if (value === null || value === undefined) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function webBaseUrl(publicBaseUrl: string): string {
  return publicBaseUrl.replace(/\/assets\/?$/, '').replace(/\/+$/, '');
}

function idempotencyKeyOf(request: FastifyRequest): string {
  const raw = request.headers['idempotency-key'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!UUID_V4.test(trimmed) && !CONTENT_HASH_KEY.test(trimmed)) {
    throw new ApiError(
      'missing_idempotency_key',
      400,
      'Idempotency-Key header is required and must be a UUID v4 or a 64-character sha256 hex digest.',
      { header: 'Idempotency-Key' },
    );
  }
  return CONTENT_HASH_KEY.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

function payloadBytes(request: FastifyRequest, body: PublishBody): number {
  const header = request.headers['content-length'];
  const parsed = typeof header === 'string' ? Number.parseInt(header, 10) : Number.NaN;
  if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  return Buffer.byteLength(JSON.stringify(body), 'utf8');
}

function assertUniqueVariableNames(variables: Variable[]): void {
  const seen = new Set<string>();
  for (const variable of variables) {
    if (seen.has(variable.name)) {
      throw new ApiError('invalid_request', 400, 'Duplicate variable name.', {
        field: 'variables',
        reason: 'duplicate name',
        name: variable.name,
      });
    }
    seen.add(variable.name);
  }
}

function searchTsvArgs(name: string, description: string, subject: string): [string, string, string] {
  return [name, description, subject];
}

async function runIngest(
  db: Db,
  deps: AppDeps,
  body: PublishBody,
  agent: ApiKeyRow,
  idempotencyKey: string,
  bytes: number,
): Promise<IngestOutcome> {
  const hash = contentHash(body.html, body.subject);
  const url = `${webBaseUrl(deps.config.publicBaseUrl)}/templates/${body.slug}`;
  const outcome = await withTransaction(db, async (client) => {
    // 5. Replay probe — same agent + same key returns the stored result, no writes.
    const replayed = await client.query<IngestEventRow>(
      `SELECT e.template_id, e.version_id, t.slug, t.status,
              v.version, v.thumbnail_url, v.content_hash
         FROM ingest_event e
         JOIN email_template t ON t.id = e.template_id
         LEFT JOIN template_version v ON v.id = e.version_id
        WHERE e.source_agent = $1 AND e.idempotency_key = $2`,
      [agent.source_agent, idempotencyKey],
    );
    const replayRow = replayed.rows[0];
    if (replayRow && replayRow.version !== null) {
      return {
        statusCode: 200,
        body: {
          template_id: replayRow.template_id,
          slug: replayRow.slug,
          version: replayRow.version,
          url,
          thumbnail_url: replayRow.thumbnail_url,
          status: replayRow.status,
          replayed: true,
          content_hash: replayRow.content_hash ?? hash,
        },
      } satisfies IngestOutcome;
    }

    // 6. Lock (or create) the logical template by slug.
    const locked = await client.query<TemplateRow>(
      'SELECT * FROM email_template WHERE slug = $1 FOR UPDATE',
      [body.slug],
    );
    let template = locked.rows[0];
    if (!template) {
      const [name, description, subject] = searchTsvArgs(
        body.name,
        body.description ?? '',
        body.subject,
      );
      const inserted = await client.query<TemplateRow>(
        `INSERT INTO email_template
           (slug, name, description, category, tags, source_agent, search_tsv)
         VALUES ($1, $2, $3, $4, $5::text[], $6,
                 setweight(to_tsvector('english', $2), 'A')
              || setweight(to_tsvector('english', $3), 'B')
              || setweight(to_tsvector('english', $7), 'C'))
         RETURNING *`,
        [
          body.slug,
          name,
          description,
          body.category ?? '',
          body.tags ?? [],
          agent.source_agent,
          subject,
        ],
      );
      template = inserted.rows[0];
      if (!template) throw new Error('Template insert returned no row.');
    }

    // 7. Deduplicate by content hash within the template.
    const existingVersion = await client.query<VersionRow>(
      `SELECT * FROM template_version
        WHERE template_id = $1 AND content_hash = $2`,
      [template.id, hash],
    );
    const duplicate = existingVersion.rows[0];
    if (duplicate) {
      // Same content published again (possibly under a different key). No new
      // version; move current_version_id back to the matching snapshot if needed.
      if (template.current_version_id !== duplicate.id) {
        await client.query(
          'UPDATE email_template SET current_version_id = $2, updated_at = now() WHERE id = $1',
          [template.id, duplicate.id],
        );
      } else {
        await client.query(
          'UPDATE email_template SET updated_at = now() WHERE id = $1',
          [template.id],
        );
      }
      template.updated_at = new Date();
      await client.query(
        `INSERT INTO ingest_event
           (template_id, version_id, source_agent, idempotency_key, payload_bytes, outcome)
         VALUES ($1, $2, $3, $4, $5, 'deduplicated')`,
        [template.id, duplicate.id, agent.source_agent, idempotencyKey, bytes],
      );
      return {
        statusCode: 200,
        body: {
          template_id: template.id,
          slug: template.slug,
          version: duplicate.version,
          url,
          thumbnail_url: duplicate.thumbnail_url,
          status: template.status,
          replayed: false,
          content_hash: duplicate.content_hash,
        },
      } satisfies IngestOutcome;
    }

    // 8–9. Allocate a monotonic version and insert the immutable snapshot.
    const next = await client.query<{ next_version: number }>(
      'SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM template_version WHERE template_id = $1',
      [template.id],
    );
    const versionNumber = next.rows[0]?.next_version ?? 1;
    const preview = sanitizePreviewHtml(body.html);
    const insertedVersion = await client.query<VersionRow>(
      `INSERT INTO template_version
         (template_id, version, subject, preheader, html, preview_html, plain_text,
          variables, content_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
       RETURNING *`,
      [
        template.id,
        versionNumber,
        body.subject,
        body.preheader ?? '',
        body.html,
        preview,
        body.plain_text ?? null,
        JSON.stringify(body.variables ?? []),
        hash,
      ],
    );
    const version = insertedVersion.rows[0];
    if (!version) throw new Error('Version insert returned no row.');

    const [name, description, subject] = searchTsvArgs(
      body.name,
      body.description ?? '',
      body.subject,
    );
    const updated = await client.query<TemplateRow>(
      `UPDATE email_template
          SET current_version_id = $2,
              name = $3,
              description = $4,
              category = $5,
              tags = $6::text[],
              thumbnail_state = 'pending',
              updated_at = now(),
              search_tsv = setweight(to_tsvector('english', $3), 'A')
                        || setweight(to_tsvector('english', $4), 'B')
                        || setweight(to_tsvector('english', $7), 'C')
        WHERE id = $1
        RETURNING *`,
      [template.id, version.id, name, description, body.category ?? '', body.tags ?? [], subject],
    );
    template = updated.rows[0] ?? template;

    // Spec §9.3 invariant: with THUMBNAILS=off there is no job at all, so the
    // outbox cannot accumulate rows on a host that has no renderer (D3).
    if (deps.config.thumbnails === 'on') {
      await client.query(
        `INSERT INTO thumbnail_job (version_id, status) VALUES ($1, 'pending')`,
        [version.id],
      );
    }
    await client.query(
      `INSERT INTO ingest_event
         (template_id, version_id, source_agent, idempotency_key, payload_bytes, outcome)
       VALUES ($1, $2, $3, $4, $5, 'created_version')`,
      [template.id, version.id, agent.source_agent, idempotencyKey, bytes],
    );

    return {
      statusCode: 201,
      body: {
        template_id: template.id,
        slug: template.slug,
        version: version.version,
        url,
        thumbnail_url: version.thumbnail_url,
        status: template.status,
        replayed: false,
        content_hash: version.content_hash,
      },
    } satisfies IngestOutcome;
  });
  return outcome;
}

function toArray(value: unknown): string[] {
  if (typeof value === 'string') return value.length > 0 ? [value] : [];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
  }
  return [];
}

function parseIntClamped(value: unknown, fallback: number): number {
  if (typeof value !== 'string' || value.trim() === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

interface ListRow extends TemplateRow {
  cv_version: number | null;
  cv_subject: string | null;
  cv_thumbnail_url: string | null;
}

function serializeListRow(row: ListRow): Record<string, unknown> {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    category: row.category,
    tags: row.tags,
    status: row.status,
    source_agent: row.source_agent,
    current_version:
      row.cv_version === null
        ? null
        : {
            version: row.cv_version,
            subject: row.cv_subject,
            thumbnail_url: row.cv_thumbnail_url,
          },
    updated_at: iso(row.updated_at),
  };
}

interface CursorPayload {
  version: number;
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): CursorPayload {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'version' in parsed &&
      typeof (parsed as { version?: unknown }).version === 'number'
    ) {
      return { version: (parsed as { version: number }).version };
    }
  } catch {
    // fall through
  }
  throw new ApiError('invalid_request', 400, 'Malformed cursor.', { field: 'cursor' });
}

function validatePatchBody(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', 400, 'Body must be a JSON object.');
  }
  const patch = body as Record<string, unknown>;
  const forbidden = new Set([
    'html',
    'subject',
    'preheader',
    'plain_text',
    'variables',
    'slug',
    'source_agent',
    'content_hash',
    'thumbnail_url',
  ]);
  const allowed = new Set(['name', 'description', 'category', 'tags', 'status']);
  for (const key of Object.keys(patch)) {
    if (forbidden.has(key)) {
      throw new ApiError('invalid_request', 400, `Field '${key}' is owned by the publishing agent.`, {
        field: key,
        reason: 'immutable field',
      });
    }
    if (!allowed.has(key)) {
      throw new ApiError('invalid_request', 400, `Unknown field '${key}'.`, {
        field: key,
        reason: 'unknown field',
      });
    }
  }
  if ('name' in patch) {
    if (typeof patch.name !== 'string' || patch.name.trim() === '' || patch.name.length > 200) {
      throw new ApiError('invalid_request', 400, 'Invalid name.', { field: 'name' });
    }
  }
  if ('description' in patch) {
    if (typeof patch.description !== 'string' || patch.description.length > 2000) {
      throw new ApiError('invalid_request', 400, 'Invalid description.', {
        field: 'description',
      });
    }
  }
  if ('category' in patch) {
    if (typeof patch.category !== 'string' || patch.category.length > 64) {
      throw new ApiError('invalid_request', 400, 'Invalid category.', { field: 'category' });
    }
  }
  if ('tags' in patch) {
    const tags = patch.tags;
    if (
      !Array.isArray(tags) ||
      tags.length > 20 ||
      tags.some((tag) => typeof tag !== 'string' || tag.length > 40)
    ) {
      throw new ApiError('invalid_request', 400, 'Invalid tags.', { field: 'tags' });
    }
  }
  if ('status' in patch) {
    if (!['draft', 'active', 'archived'].includes(String(patch.status))) {
      throw new ApiError('invalid_request', 400, 'Invalid status.', { field: 'status' });
    }
  }
  return patch;
}

async function requireJsonContentType(request: FastifyRequest): Promise<void> {
  const raw = request.headers['content-type'];
  const contentType = Array.isArray(raw) ? raw[0] : raw;
  if (
    typeof contentType !== 'string' ||
    !contentType.toLowerCase().startsWith('application/json')
  ) {
    throw new ApiError(
      'unsupported_media_type',
      415,
      'Content-Type must be application/json.',
    );
  }
}

export function registerTemplateRoutes(app: FastifyInstance, deps: AppDeps): void {
  async function rateLimit(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const key = request.apiKey?.key_hash ?? 'anonymous';
    const result = deps.limiter.consume(key);
    applyRateLimitHeaders(reply, result);
    if (!result.allowed) {
      throw new ApiError('rate_limited', 429, 'Rate limit exceeded (60 requests/minute).');
    }
  }

  // ---- POST /api/v1/templates — ingest -------------------------------------
  app.post<{ Body: PublishBody }>(
    '/api/v1/templates',
    {
      preHandler: [requireApiKey, rateLimit],
      preValidation: requireJsonContentType,
      schema: { body: PUBLISH_SCHEMA },
    },
    async (request, reply) => {
      const agent = request.apiKey;
      if (!agent) throw new ApiError('unauthenticated', 401, 'Missing API key.');
      const idempotencyKey = idempotencyKeyOf(request);
      const body = request.body;
      assertPayloadCaps(body);
      assertUniqueVariableNames(body.variables ?? []);

      let result: IngestOutcome | undefined;
      for (let attempt = 0; attempt < 2 && !result; attempt += 1) {
        try {
          result = await runIngest(
            deps.db,
            deps,
            body,
            agent,
            idempotencyKey,
            payloadBytes(request, body),
          );
        } catch (error) {
          const retryable = isUniqueViolation(error) && attempt === 0;
          if (!retryable) {
            if (isUniqueViolation(error)) {
              throw new ApiError(
                'conflict',
                409,
                'Concurrent publish for this slug with conflicting content.',
              );
            }
            throw error;
          }
        }
      }
      if (!result) {
        throw new ApiError('conflict', 409, 'Concurrent publish could not be resolved.');
      }
      return reply.status(result.statusCode).send(result.body);
    },
  );

  // ---- GET /api/v1/templates — list ----------------------------------------
  app.get<{ Querystring: Record<string, unknown> }>(
    '/api/v1/templates',
    async (request, reply) => {
      const q = typeof request.query.q === 'string' ? request.query.q.trim() : '';
      const category =
        typeof request.query.category === 'string' ? request.query.category.trim() : '';
      const statuses = parseStatusFilter(request.query.status);
      const tags = toArray(request.query.tag);
      const sourceAgents = toArray(request.query.source_agent);
      const sortRaw = typeof request.query.sort === 'string' ? request.query.sort : 'updated_at';

      const params: unknown[] = [];
      const conditions: string[] = [];
      const add = (value: unknown): string => {
        params.push(value);
        return `$${params.length}`;
      };

      if (q !== '') {
        conditions.push(`t.search_tsv @@ plainto_tsquery('english', ${add(q)})`);
      }
      if (category !== '') conditions.push(`t.category = ${add(category)}`);
      if (statuses.length > 0) {
        conditions.push(`t.status = ANY(${add(statuses)}::template_status[])`);
      }
      if (sourceAgents.length > 0) {
        conditions.push(`t.source_agent = ANY(${add(sourceAgents)}::text[])`);
      }
      for (const tag of tags) {
        conditions.push(`t.tags @> ARRAY[${add(tag)}]::text[]`);
      }
      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const count = await deps.db.query<{ total: number }>(
        `SELECT COUNT(*)::int AS total FROM email_template t ${where}`,
        params,
      );
      const total = count.rows[0]?.total ?? 0;

      const requestedSize = parseIntClamped(request.query.size, 24);
      const size = Math.min(100, Math.max(1, requestedSize));
      const lastPage = Math.max(1, Math.ceil(total / size));
      const requestedPage = parseIntClamped(request.query.page, 1);
      const number = Math.min(Math.max(1, requestedPage), lastPage);
      const offset = (number - 1) * size;

      const orderBy =
        sortRaw === 'name'
          ? 't.name ASC, t.id DESC'
          : sortRaw === 'created_at'
            ? 't.created_at DESC, t.id DESC'
            : 't.updated_at DESC, t.id DESC';

      const limitPlaceholder = add(size);
      const offsetPlaceholder = add(offset);
      const rows = await deps.db.query<ListRow>(
        `SELECT t.id, t.slug, t.name, t.description, t.category, t.tags, t.status,
                t.source_agent, t.created_at, t.updated_at,
                v.version AS cv_version,
                v.subject AS cv_subject,
                v.thumbnail_url AS cv_thumbnail_url
           FROM email_template t
           LEFT JOIN template_version v ON v.id = t.current_version_id
           ${where}
          ORDER BY ${orderBy}
          LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
        params,
      );

      return reply.send({
        data: rows.rows.map(serializeListRow),
        page: {
          number,
          size,
          total,
          has_more: number * size < total,
        },
      });
    },
  );

  // ---- GET /api/v1/templates/{slug} — detail -------------------------------
  app.get<{ Params: { slug: string } }>(
    '/api/v1/templates/:slug',
    async (request, reply) => {
      const detail = await renderDetail(deps.db, request.params.slug);
      if (!detail) {
        throw new ApiError(
          'not_found',
          404,
          `No template with slug '${request.params.slug}'.`,
          { slug: request.params.slug },
        );
      }
      return reply.send(detail);
    },
  );

  // ---- GET /api/v1/templates/{slug}/versions — cursor-paginated history ----
  app.get<{ Params: { slug: string }; Querystring: Record<string, unknown> }>(
    '/api/v1/templates/:slug/versions',
    async (request, reply) => {
      const template = await deps.db.query<TemplateRow>(
        'SELECT * FROM email_template WHERE slug = $1',
        [request.params.slug],
      );
      const row = template.rows[0];
      if (!row) {
        throw new ApiError(
          'not_found',
          404,
          `No template with slug '${request.params.slug}'.`,
          { slug: request.params.slug },
        );
      }

      const requestedLimit = parseIntClamped(
        request.query.limit ?? request.query.size,
        20,
      );
      const limit = Math.min(100, Math.max(1, requestedLimit));
      const rawCursor =
        typeof request.query.cursor === 'string' ? request.query.cursor : undefined;
      const cursor = rawCursor ? decodeCursor(rawCursor) : null;

      const params: unknown[] = [row.id];
      let versionFilter = '';
      if (cursor) {
        params.push(cursor.version);
        versionFilter = ` AND version < $${params.length}`;
      }
      params.push(limit + 1);
      const result = await deps.db.query<VersionRow>(
        `SELECT * FROM template_version
          WHERE template_id = $1${versionFilter}
          ORDER BY version DESC
          LIMIT $${params.length}`,
        params,
      );
      const hasMore = result.rows.length > limit;
      const page = hasMore ? result.rows.slice(0, limit) : result.rows;
      const last = page[page.length - 1];

      return reply.send({
        data: page.map((version) => ({
          id: version.id,
          version: version.version,
          subject: version.subject,
          content_hash: version.content_hash,
          thumbnail_url: version.thumbnail_url,
          created_at: iso(version.created_at),
          is_current: version.id === row.current_version_id,
        })),
        pagination: {
          next_cursor: hasMore && last ? encodeCursor({ version: last.version }) : null,
          has_more: hasMore,
        },
      });
    },
  );

  // ---- GET /api/v1/templates/{slug}/versions/{version} --------------------
  app.get<{ Params: { slug: string; version: string } }>(
    '/api/v1/templates/:slug/versions/:version',
    async (request, reply) => {
      const versionNumber = Number.parseInt(request.params.version, 10);
      if (!Number.isFinite(versionNumber) || versionNumber < 1) {
        throw new ApiError('not_found', 404, 'Version not found.');
      }
      const result = await deps.db.query<VersionRow>(
        `SELECT v.* FROM template_version v
           JOIN email_template t ON t.id = v.template_id
          WHERE t.slug = $1 AND v.version = $2`,
        [request.params.slug, versionNumber],
      );
      const version = result.rows[0];
      if (!version) {
        throw new ApiError(
          'not_found',
          404,
          `No version ${request.params.version} for slug '${request.params.slug}'.`,
        );
      }
      return reply.send({
        id: version.id,
        template_id: version.template_id,
        version: version.version,
        subject: version.subject,
        preheader: version.preheader,
        html: version.html,
        preview_html: version.preview_html,
        plain_text: version.plain_text,
        variables: version.variables,
        thumbnail_url: version.thumbnail_url,
        content_hash: version.content_hash,
        created_at: iso(version.created_at),
      });
    },
  );

  // ---- PATCH /api/v1/templates/{slug} — curate (admin session) ------------
  app.patch<{ Params: { slug: string }; Body: unknown }>(
    '/api/v1/templates/:slug',
    { preHandler: [requireAdmin, requireJsonContentType] },
    async (request, reply) => {
      const patch = validatePatchBody(request.body);
      const existing = await deps.db.query<TemplateRow & { current_subject: string | null }>(
        `SELECT t.*, v.subject AS current_subject
           FROM email_template t
           LEFT JOIN template_version v ON v.id = t.current_version_id
          WHERE t.slug = $1`,
        [request.params.slug],
      );
      const row = existing.rows[0];
      if (!row) {
        throw new ApiError(
          'not_found',
          404,
          `No template with slug '${request.params.slug}'.`,
          { slug: request.params.slug },
        );
      }

      const name = typeof patch.name === 'string' ? patch.name : row.name;
      const description =
        typeof patch.description === 'string' ? patch.description : row.description;
      const category = typeof patch.category === 'string' ? patch.category : row.category;
      const tags = Array.isArray(patch.tags) ? (patch.tags as string[]) : row.tags;
      const status =
        typeof patch.status === 'string'
          ? (patch.status as TemplateRow['status'])
          : row.status;

      await deps.db.query(
        `UPDATE email_template
            SET name = $2,
                description = $3,
                category = $4,
                tags = $5::text[],
                status = $6::template_status,
                updated_at = now(),
                search_tsv = setweight(to_tsvector('english', $2), 'A')
                          || setweight(to_tsvector('english', $3), 'B')
                          || setweight(to_tsvector('english', COALESCE($7, '')), 'C')
          WHERE id = $1`,
        [row.id, name, description, category, tags, status, row.current_subject],
      );

      await deps.db.query(
        `INSERT INTO audit_log (actor, action, target, detail)
         VALUES ('admin', 'template.updated', $1, $2::jsonb)`,
        [row.slug, JSON.stringify(patch)],
      );

      const detail = await renderDetail(deps.db, row.slug);
      return reply.send(detail);
    },
  );
}
