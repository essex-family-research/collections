-- Dev-first, expand-only companion to 001/002 (QA fixes, flag OFF by default).
-- Apply with a migration role on a disposable Neon dev branch or local
-- PostgreSQL first, verify grants, and only then consider Production with
-- explicit owner (Michael) approval. Never run against Production from a
-- Pull Request workflow.
--
-- Rollout order (each step separately verified):
--   1. Apply this migration (003): views + claim_nonce + sentinel table.
--      Legacy table grants are still in place, so old code keeps working.
--   2. Deploy code that reads the views, claims nonces in the database, and
--      uses the split WILLS_READER_DATABASE_URL / WILLS_MEDIA_DATABASE_URL.
--   3. Apply 004 to revoke the legacy table grants.
--   4. On the DEV branch only, the owner inserts the sentinel row (see
--      collections.wills_environment below). This migration deliberately
--      inserts NO sentinel row: a database without a dev sentinel row is a
--      database the importer must refuse.
--
-- Objects:
--   collections.wills_member_catalogue  reader view: published rows only,
--                                       no source_* columns, no drafts.
--   collections.wills_member_revisions  reader view: active/previous only.
--   collections.wills_media_documents   media view: published document rows
--                                       joined to the active published
--                                       catalogue row (the JOIN the media
--                                       role previously could not perform).
--   collections.claim_nonce(text, timestamptz)
--                                       SECURITY DEFINER single-use nonce
--                                       claim shared by every isolate.
--   collections.wills_environment       importer sentinel (owner-seeded).

CREATE SCHEMA IF NOT EXISTS collections;
REVOKE ALL ON SCHEMA collections FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Environment sentinel: exactly one row, seeded by the owner per database.
-- The importer binds endpoint host + branch id + login role to this row and
-- refuses to write when it is absent or says anything other than dev.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS collections.wills_environment (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  environment text NOT NULL CHECK (environment IN ('dev', 'production')),
  branch_id text NOT NULL CHECK (length(trim(branch_id)) > 0),
  endpoint_host text NOT NULL CHECK (length(trim(endpoint_host)) > 0),
  writer_role text NOT NULL CHECK (length(trim(writer_role)) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON collections.wills_environment FROM PUBLIC;
REVOKE ALL ON collections.wills_environment FROM collections_reader;
REVOKE ALL ON collections.wills_environment FROM collections_media;
-- The importer login (member of collections_writer) may read the sentinel.
GRANT SELECT ON collections.wills_environment TO collections_writer;

-- ---------------------------------------------------------------------------
-- Single-use identity nonces. Only the SHA-256 hash is stored; rows live for
-- the token lifetime plus a 60-second grace and are purged on every claim.
-- No role gets direct table access: claim_nonce (SECURITY DEFINER, owned by
-- the migration role) is the only path in.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS collections.wills_identity_nonces (
  nonce_hash text PRIMARY KEY CHECK (nonce_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wills_identity_nonces_expires_idx
  ON collections.wills_identity_nonces (expires_at);
REVOKE ALL ON collections.wills_identity_nonces FROM PUBLIC;
REVOKE ALL ON collections.wills_identity_nonces FROM collections_reader;
REVOKE ALL ON collections.wills_identity_nonces FROM collections_media;
REVOKE ALL ON collections.wills_identity_nonces FROM collections_writer;

CREATE OR REPLACE FUNCTION collections.claim_nonce(p_nonce text, p_expires_at timestamptz)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, collections
AS $$
DECLARE
  v_hash text;
  v_inserted text;
BEGIN
  IF p_nonce IS NULL OR length(p_nonce) < 16 OR length(p_nonce) > 128 THEN
    RETURN false;
  END IF;
  -- The token lifetime is at most 60s; reject absurd expiry claims so a
  -- caller with EXECUTE cannot park rows far in the future or the past.
  IF p_expires_at IS NULL
     OR p_expires_at > now() + interval '5 minutes'
     OR p_expires_at < now() - interval '5 minutes' THEN
    RETURN false;
  END IF;
  DELETE FROM collections.wills_identity_nonces WHERE expires_at <= now();
  v_hash := encode(sha256(convert_to(p_nonce, 'UTF8')), 'hex');
  INSERT INTO collections.wills_identity_nonces (nonce_hash, expires_at)
  VALUES (v_hash, greatest(p_expires_at + interval '60 seconds', now() + interval '60 seconds'))
  ON CONFLICT (nonce_hash) DO NOTHING
  RETURNING nonce_hash INTO v_inserted;
  RETURN v_inserted IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION collections.claim_nonce(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collections.claim_nonce(text, timestamptz)
  TO collections_reader, collections_media;

-- ---------------------------------------------------------------------------
-- Reader member views. The view owner (migration role) holds the underlying
-- table access; collections_reader only ever sees published member metadata.
-- Draft rows and source_* provenance columns are absent at the DB layer, not
-- merely filtered by application SQL.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW collections.wills_member_catalogue AS
SELECT
  revision,
  id,
  surname,
  first_name,
  year,
  century,
  parish,
  occupation,
  county,
  archive,
  reference,
  state,
  has_pdf
FROM public.wills_catalogue
WHERE state = 'published';
REVOKE ALL ON collections.wills_member_catalogue FROM PUBLIC;
REVOKE ALL ON collections.wills_member_catalogue FROM collections_media;
REVOKE ALL ON collections.wills_member_catalogue FROM collections_writer;
GRANT USAGE ON SCHEMA collections TO collections_reader;
GRANT SELECT ON collections.wills_member_catalogue TO collections_reader;

CREATE OR REPLACE VIEW collections.wills_member_revisions AS
SELECT revision, status
FROM public.wills_revisions
WHERE status IN ('active', 'previous');
REVOKE ALL ON collections.wills_member_revisions FROM PUBLIC;
REVOKE ALL ON collections.wills_member_revisions FROM collections_media;
REVOKE ALL ON collections.wills_member_revisions FROM collections_writer;
GRANT SELECT ON collections.wills_member_revisions TO collections_reader;

-- ---------------------------------------------------------------------------
-- Media lookup view: the published-document JOIN, performed by the view
-- owner so collections_media needs no catalogue or documents-table grant.
-- Held documents and draft/unpublished catalogue rows never appear.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW collections.wills_media_documents AS
SELECT
  d.will_id,
  d.r2_key,
  d.mime,
  d.size_bytes,
  d.original_name,
  d.state
FROM collections.wills_documents AS d
JOIN public.wills_catalogue AS c
  ON c.id = d.will_id
 AND c.revision = (SELECT revision FROM public.wills_revisions WHERE status = 'active')
 AND c.state = 'published'
WHERE d.state = 'published';
REVOKE ALL ON collections.wills_media_documents FROM PUBLIC;
REVOKE ALL ON collections.wills_media_documents FROM collections_reader;
REVOKE ALL ON collections.wills_media_documents FROM collections_writer;
GRANT USAGE ON SCHEMA collections TO collections_media;
GRANT SELECT ON collections.wills_media_documents TO collections_media;
