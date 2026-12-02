-- 0002_repair — server-side admin sessions (SECURITY M1).
-- A live row must exist for an admin cookie to be honoured; logout writes
-- revoked_at, so a captured cookie stops working immediately.

CREATE TABLE admin_session (
  id         text PRIMARY KEY,                  -- 128-bit random hex id, signed cookie value
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  ip_hash    text                               -- sha256(client ip), never the raw address
);

CREATE INDEX idx_admin_session_live ON admin_session (expires_at)
  WHERE revoked_at IS NULL;
