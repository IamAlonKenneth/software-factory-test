-- 0001_init — Template Gallery schema (System Architecture §5.1–5.2).
-- Structure is verbatim from the ratified DDL. One additive column is present:
-- template_version.preview_html, sanctioned by §8.1 ("cached on the version row or
-- derived deterministically at read time — implementation choice").

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- trigram index for slug/name search

CREATE TYPE template_status AS ENUM ('draft', 'active', 'archived');

CREATE TABLE email_template (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  owner_id           uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  slug               text NOT NULL,
  name               text NOT NULL,
  description        text NOT NULL DEFAULT '',
  category           text NOT NULL DEFAULT '',
  tags               text[] NOT NULL DEFAULT '{}',
  status             template_status NOT NULL DEFAULT 'draft',
  current_version_id uuid,                        -- FK added below (circular)
  source_agent       text NOT NULL,
  search_tsv         tsvector NOT NULL,           -- maintained by ingest/PATCH handlers
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_email_template_slug UNIQUE (slug),
  CONSTRAINT ck_email_template_slug CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,63}[a-z0-9]$'),
  CONSTRAINT ck_email_template_name CHECK (length(trim(name)) > 0 AND length(name) <= 200)
);

CREATE TABLE template_version (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  template_id   uuid NOT NULL REFERENCES email_template(id) ON DELETE CASCADE,
  version       integer NOT NULL,
  subject       text NOT NULL,
  preheader     text NOT NULL DEFAULT '',
  html          text NOT NULL,
  preview_html  text NOT NULL DEFAULT '',         -- sanitized at ingest, §8.1
  plain_text    text,
  variables     jsonb NOT NULL DEFAULT '[]'::jsonb,
  thumbnail_url text,
  content_hash  text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_template_version_num   UNIQUE (template_id, version),
  CONSTRAINT uq_template_version_hash  UNIQUE (template_id, content_hash),
  CONSTRAINT ck_template_version_subject CHECK (length(trim(subject)) > 0 AND length(subject) <= 200),
  CONSTRAINT ck_template_version_html    CHECK (length(html) > 0 AND length(html) <= 524288),
  CONSTRAINT ck_template_version_hashfmt CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT ck_template_version_varsz  CHECK (jsonb_array_length(variables) <= 50)
);

-- Resolve the circular FK: current_version_id -> template_version
ALTER TABLE email_template
  ADD CONSTRAINT fk_email_template_current_version
  FOREIGN KEY (current_version_id) REFERENCES template_version(id)
  ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE ingest_event (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  template_id     uuid NOT NULL REFERENCES email_template(id) ON DELETE CASCADE,
  version_id      uuid REFERENCES template_version(id) ON DELETE SET NULL,
  source_agent    text NOT NULL,
  idempotency_key text NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  payload_bytes   integer NOT NULL,
  outcome         text NOT NULL DEFAULT 'created_version',  -- created_version | deduplicated | replayed | error
  CONSTRAINT uq_ingest_event_idem UNIQUE (source_agent, idempotency_key),
  CONSTRAINT ck_ingest_event_outcome CHECK (outcome IN ('created_version','deduplicated','replayed','error'))
);

CREATE TABLE api_key (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  owner_id     uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  source_agent text NOT NULL,
  key_prefix   text NOT NULL,          -- first 8 chars after the 'tg_' prefix, for display
  key_hash     text NOT NULL,          -- hex(sha256(raw_key))
  scopes       text[] NOT NULL DEFAULT ARRAY['templates:write'],
  status       text NOT NULL DEFAULT 'active',   -- active | revoked
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz,
  CONSTRAINT uq_api_key_hash UNIQUE (key_hash),
  CONSTRAINT ck_api_key_hashfmt CHECK (key_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT ck_api_key_status CHECK (status IN ('active','revoked'))
);

CREATE TABLE thumbnail_job (           -- transactional outbox for async rendering
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id   uuid NOT NULL REFERENCES template_version(id) ON DELETE CASCADE,
  status       text NOT NULL DEFAULT 'pending',   -- pending | running | done | failed
  attempts     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  claimed_at   timestamptz,
  finished_at  timestamptz,
  CONSTRAINT ck_thumbnail_job_status CHECK (status IN ('pending','running','done','failed'))
);

CREATE TABLE audit_log (               -- admin-side audit trail (curation, key rotation)
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  actor      text NOT NULL,            -- 'admin' or agent source_agent
  action     text NOT NULL,            -- e.g. template.status_changed, api_key.rotated
  target     text NOT NULL,            -- e.g. slug or key_prefix
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- §5.2 indexes
CREATE UNIQUE INDEX uq_email_template_slug_btree ON email_template (slug);
CREATE INDEX idx_email_template_updated ON email_template (updated_at DESC, id DESC);
CREATE INDEX idx_email_template_status_updated ON email_template (status, updated_at DESC, id DESC);
CREATE INDEX idx_email_template_category ON email_template (category, updated_at DESC)
  WHERE category <> '';
CREATE INDEX idx_email_template_tags_gin ON email_template USING GIN (tags);
CREATE INDEX idx_email_template_source_agent ON email_template (source_agent);
CREATE INDEX idx_email_template_search_tsv ON email_template USING GIN (search_tsv);
CREATE INDEX idx_email_template_slug_trgm ON email_template USING GIN (slug gin_trgm_ops);
CREATE INDEX idx_ingest_event_template ON ingest_event (template_id, received_at DESC);
CREATE INDEX idx_api_key_source_agent ON api_key (source_agent);
CREATE INDEX idx_thumbnail_job_claim ON thumbnail_job (status, created_at)
  WHERE status = 'pending';
CREATE INDEX idx_audit_log_target ON audit_log (target, created_at DESC);
