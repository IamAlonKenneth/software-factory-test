-- 0003_thumbnail_state — spec §9.3 amendment (worker-only thumbnails, ADR 0004 D3).
--
-- The gallery needs to distinguish "no thumbnail yet" from "rendering failed"
-- so the card can show the neutral placeholder with the right copy. The state
-- lives on the template because the card renders the current version.
--
-- 'pending' is the default for existing rows: a thumbnail may already exist in
-- storage (thumbnail_url is not null), but no worker had recorded a state before
-- this column existed, so every row starts neutral and the next publish or
-- worker run moves it to ready/failed.

ALTER TABLE email_template
  ADD COLUMN thumbnail_state text NOT NULL DEFAULT 'pending'
  CONSTRAINT ck_email_template_thumbnail_state
  CHECK (thumbnail_state IN ('pending', 'ready', 'failed'));
