import type { Db } from '../db.js';

export interface VersionRow {
  id: string;
  tenant_id: string;
  template_id: string;
  version: number;
  subject: string;
  preheader: string;
  html: string;
  preview_html: string;
  plain_text: string | null;
  variables: Array<{ name: string; required?: boolean; example?: unknown }>;
  thumbnail_url: string | null;
  content_hash: string;
  created_at: Date;
}

interface DetailRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  status: 'draft' | 'active' | 'archived';
  source_agent: string;
  created_at: Date;
  updated_at: Date;
  version_id: string | null;
  version_number: number | null;
  subject: string | null;
  preheader: string | null;
  html: string | null;
  preview_html: string | null;
  plain_text: string | null;
  variables: VersionRow['variables'] | null;
  thumbnail_url: string | null;
  content_hash: string | null;
  version_created_at: Date | null;
  version_count: number;
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export interface TemplateDetail {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  status: 'draft' | 'active' | 'archived';
  source_agent: string;
  created_at: string | null;
  updated_at: string | null;
  current_version: {
    id: string;
    version: number;
    subject: string;
    preheader: string;
    html: string;
    preview_html: string;
    plain_text: string | null;
    variables: VersionRow['variables'];
    thumbnail_url: string | null;
    content_hash: string;
    created_at: string | null;
  } | null;
  version_count: number;
}

/** Full detail payload — used by GET /{slug} and by PATCH's response. */
export async function renderDetail(db: Db, slug: string): Promise<TemplateDetail | null> {
  const result = await db.query<DetailRow>(
    `SELECT t.id, t.slug, t.name, t.description, t.category, t.tags, t.status,
            t.source_agent, t.created_at, t.updated_at,
            v.id AS version_id,
            v.version AS version_number,
            v.subject, v.preheader, v.html, v.preview_html, v.plain_text,
            v.variables, v.thumbnail_url, v.content_hash,
            v.created_at AS version_created_at,
            (SELECT COUNT(*)::int FROM template_version tv WHERE tv.template_id = t.id)
              AS version_count
       FROM email_template t
       LEFT JOIN template_version v ON v.id = t.current_version_id
      WHERE t.slug = $1`,
    [slug],
  );
  const row = result.rows[0];
  if (!row) return null;

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    category: row.category,
    tags: row.tags,
    status: row.status,
    source_agent: row.source_agent,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    current_version:
      row.version_id === null
        ? null
        : {
            id: row.version_id,
            version: row.version_number ?? 0,
            subject: row.subject ?? '',
            preheader: row.preheader ?? '',
            html: row.html ?? '',
            preview_html: row.preview_html ?? '',
            plain_text: row.plain_text,
            variables: row.variables ?? [],
            thumbnail_url: row.thumbnail_url,
            content_hash: row.content_hash ?? '',
            created_at: iso(row.version_created_at),
          },
    version_count: row.version_count,
  };
}
