-- Admin catalogue (contract v1, platform d070aa4; collections tasks 3.1-3.11).
-- Expand-only. NOT applied to production by this change: production migration
-- is Michael's gate. Apply on a dev/preview Neon branch first and verify.
-- One record has many ordered files (assets). Originals live privately in
-- R2 essex-archives; only the object key is stored here, never exposed.

-- Whole file is one transaction: a failed re-apply leaves no partial
-- schema behind. (No CREATE INDEX CONCURRENTLY is used.)
BEGIN;

CREATE SCHEMA IF NOT EXISTS collections;
REVOKE ALL ON SCHEMA collections FROM PUBLIC;

CREATE TABLE IF NOT EXISTS collections.admin_records (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('WILL','MAP')),
  status text NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT','NEEDS_REVIEW','PUBLISHED','UNPUBLISHED','DELETED')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  fields jsonb NOT NULL DEFAULT '{}'::jsonb,
  download_rights text NOT NULL DEFAULT 'PRIVATE'
    CHECK (download_rights IN ('MEMBERS_DOWNLOAD','VIEW_ONLY','PRIVATE')),
  -- Evidenced public-display rights for the guest blurred Map preview.
  -- Separate from download_rights; never inferred from age/filename.
  public_display_rights text NOT NULL DEFAULT 'UNKNOWN'
    CHECK (public_display_rights IN ('EVIDENCED','UNKNOWN','RESTRICTED')),
  public_display_evidence text,
  -- Atomic counters (single-row UPDATE rechecked after lock waits, unlike
  -- aggregate subqueries on the statement snapshot): reserved_bytes =
  -- file bytes + STAGED/UPLOADED upload bytes (100 MiB record quota);
  -- next_file_sequence hands out unique file sequences at complete.
  reserved_bytes bigint NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
  next_file_sequence integer NOT NULL DEFAULT 0 CHECK (next_file_sequence >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS admin_records_kind_status_idx
  ON collections.admin_records (kind, status, updated_at DESC, id);
CREATE INDEX IF NOT EXISTS admin_records_published_idx
  ON collections.admin_records (kind, id) WHERE status = 'PUBLISHED';
-- One live record per kind+archive+reference (create duplicate = 409).
-- NOTE: creating this on a dev branch with existing duplicates will fail;
-- resolve duplicates first. Never applied to production by this change.
CREATE UNIQUE INDEX IF NOT EXISTS admin_records_archive_reference_uidx
  ON collections.admin_records (kind, (fields->>'archive'), (fields->>'reference'))
  WHERE status <> 'DELETED'
    AND coalesce(fields->>'archive','') <> ''
    AND coalesce(fields->>'reference','') <> '';

CREATE TABLE IF NOT EXISTS collections.admin_files (
  id uuid PRIMARY KEY,
  record_id uuid NOT NULL REFERENCES collections.admin_records(id),
  file_name text NOT NULL,
  mime_type text NOT NULL,
  byte_length bigint NOT NULL CHECK (byte_length >= 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  r2_key text NOT NULL,
  rights_status text NOT NULL DEFAULT 'unknown'
    CHECK (rights_status IN ('allowed','restricted','unknown')),
  -- Evidence recorded when rights_status is set via the Admin file-rights
  -- PATCH ('allowed' requires it; never inferred from age/filename).
  rights_evidence text,
  rights_actor_id text,
  rights_updated_at timestamptz,
  sequence integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- DEFERRABLE so a fileIds reorder that swaps two sequences is checked
  -- at commit, not per row mid-UPDATE (immediate unique index would
  -- raise 23505 on a swap).
  CONSTRAINT admin_files_record_sequence_uidx
    UNIQUE (record_id, sequence) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX IF NOT EXISTS admin_files_record_idx
  ON collections.admin_files (record_id, sequence, created_at, id);

CREATE TABLE IF NOT EXISTS collections.admin_uploads (
  id uuid PRIMARY KEY,
  record_id uuid NOT NULL REFERENCES collections.admin_records(id),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  status text NOT NULL DEFAULT 'STAGED'
    CHECK (status IN ('STAGED','UPLOADED','COMPLETE','EXPIRED')),
  file_name text NOT NULL,
  mime_type text NOT NULL,
  byte_length bigint NOT NULL CHECK (byte_length >= 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  staging_key text NOT NULL,
  file_id uuid REFERENCES collections.admin_files(id),
  actor_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_uploads_record_idx
  ON collections.admin_uploads (record_id, status);
CREATE INDEX IF NOT EXISTS admin_uploads_expiry_idx
  ON collections.admin_uploads (expires_at) WHERE status IN ('STAGED','UPLOADED');

-- Actor-scoped idempotency: one day retention, replay precedes If-Match.
CREATE TABLE IF NOT EXISTS collections.admin_idempotency (
  actor_id text NOT NULL,
  method text NOT NULL,
  path text NOT NULL,
  idempotency_key uuid NOT NULL,
  payload_hash text NOT NULL,
  state text NOT NULL DEFAULT 'COMPLETE' CHECK (state IN ('PENDING','COMPLETE')),
  response_status integer,
  response_body jsonb,
  response_etag text,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '1 day'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, method, path, idempotency_key)
);

-- Durable studio review-decision operations (task 3.10): same ID + payload
-- replays the stored result; different payload is 409; never double-apply.
CREATE TABLE IF NOT EXISTS collections.admin_operations (
  operation_id uuid PRIMARY KEY,
  payload_hash text NOT NULL,
  held_item_id uuid NOT NULL,
  target_kind text NOT NULL CHECK (target_kind IN ('WILL','MAP')),
  target_id uuid NOT NULL,
  expected_target_version integer NOT NULL,
  decision text NOT NULL CHECK (decision IN ('APPROVE','REJECT')),
  policy_version integer NOT NULL,
  state text NOT NULL CHECK (state IN ('APPLIED','NO_EFFECT')),
  target_version integer,
  applied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS collections.admin_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_kind text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  target_kind text,
  target_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('SUCCESS','DENIED','NO_EFFECT','REPLAY')),
  reason text,
  request_id text,
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_created_idx
  ON collections.admin_audit (created_at DESC, id DESC);

-- Re-apply safety for a dev branch created from an earlier draft of this file.
ALTER TABLE collections.admin_idempotency ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'COMPLETE';
ALTER TABLE collections.admin_idempotency ALTER COLUMN response_status DROP NOT NULL;
ALTER TABLE collections.admin_idempotency ALTER COLUMN response_body DROP NOT NULL;
ALTER TABLE collections.admin_audit ADD COLUMN IF NOT EXISTS before_state jsonb;
ALTER TABLE collections.admin_audit ADD COLUMN IF NOT EXISTS after_state jsonb;
ALTER TABLE collections.admin_records
  ADD COLUMN IF NOT EXISTS reserved_bytes bigint NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0);
ALTER TABLE collections.admin_records
  ADD COLUMN IF NOT EXISTS next_file_sequence integer NOT NULL DEFAULT 0 CHECK (next_file_sequence >= 0);
ALTER TABLE collections.admin_files ADD COLUMN IF NOT EXISTS rights_evidence text;
ALTER TABLE collections.admin_files ADD COLUMN IF NOT EXISTS rights_actor_id text;
ALTER TABLE collections.admin_files ADD COLUMN IF NOT EXISTS rights_updated_at timestamptz;
-- Replace the earlier draft's immediate unique index with the deferrable
-- constraint. The plain index and the constraint share one name, so the
-- index must be dropped BEFORE adding the constraint (adding first fails:
-- relation "admin_files_record_sequence_uidx" already exists). Both steps
-- run in this single DO block inside the file transaction, so the swap is
-- atomic and uniqueness never lapses for other sessions. On a fresh
-- install the constraint already exists and this is a no-op; the index
-- backing the constraint is never dropped.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'admin_files_record_sequence_uidx'
                   AND conrelid = 'collections.admin_files'::regclass) THEN
    IF EXISTS (SELECT 1 FROM pg_class c
               JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = 'collections'
                 AND c.relname = 'admin_files_record_sequence_uidx'
                 AND c.relkind = 'i'
                 AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = c.oid)) THEN
      DROP INDEX collections.admin_files_record_sequence_uidx;
    END IF;
    ALTER TABLE collections.admin_files
      ADD CONSTRAINT admin_files_record_sequence_uidx
      UNIQUE (record_id, sequence) DEFERRABLE INITIALLY DEFERRED;
  END IF;
END $$;
-- Backfill/reconcile counters from the rows they summarise. Run quiesced
-- (no concurrent Admin writes) when re-applying on a branch with data.
UPDATE collections.admin_records r SET
  reserved_bytes =
    COALESCE((SELECT sum(byte_length) FROM collections.admin_files f
              WHERE f.record_id = r.id), 0)
    + COALESCE((SELECT sum(byte_length) FROM collections.admin_uploads u
                WHERE u.record_id = r.id AND u.status IN ('STAGED','UPLOADED')), 0),
  next_file_sequence = GREATEST(r.next_file_sequence,
    COALESCE((SELECT max(sequence) + 1 FROM collections.admin_files f
              WHERE f.record_id = r.id), 0));
DO $$
BEGIN
  ALTER TABLE collections.admin_audit DROP CONSTRAINT IF EXISTS admin_audit_outcome_check;
  ALTER TABLE collections.admin_audit ADD CONSTRAINT admin_audit_outcome_check
    CHECK (outcome IN ('SUCCESS','DENIED','NO_EFFECT','REPLAY'));
  ALTER TABLE collections.admin_idempotency DROP CONSTRAINT IF EXISTS admin_idempotency_state_check;
  ALTER TABLE collections.admin_idempotency ADD CONSTRAINT admin_idempotency_state_check
    CHECK (state IN ('PENDING','COMPLETE'));
END $$;

REVOKE ALL ON collections.admin_records FROM PUBLIC;
REVOKE ALL ON collections.admin_files FROM PUBLIC;
REVOKE ALL ON collections.admin_uploads FROM PUBLIC;
REVOKE ALL ON collections.admin_idempotency FROM PUBLIC;
REVOKE ALL ON collections.admin_operations FROM PUBLIC;
REVOKE ALL ON collections.admin_audit FROM PUBLIC;

-- Writer role for the Admin API (login provisioned separately, never in git).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'collections_admin') THEN
    CREATE ROLE collections_admin NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA collections TO collections_admin;
GRANT SELECT, INSERT, UPDATE ON collections.admin_records TO collections_admin;
GRANT SELECT, INSERT, UPDATE ON collections.admin_files TO collections_admin;
GRANT SELECT, INSERT, UPDATE, DELETE ON collections.admin_uploads TO collections_admin;
GRANT SELECT, INSERT, UPDATE, DELETE ON collections.admin_idempotency TO collections_admin;
GRANT SELECT, INSERT ON collections.admin_operations TO collections_admin;
GRANT INSERT ON collections.admin_audit TO collections_admin;
-- Mutation statements use INSERT ... RETURNING id on the audit CTE, which
-- requires SELECT privilege on the returned column. Column-level only:
-- the writer still cannot read audit contents.
GRANT SELECT (id) ON collections.admin_audit TO collections_admin;

-- Admin/member nonce claims reuse collections.claim_nonce (wills migration 003).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = 'collections' AND p.proname = 'claim_nonce') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION collections.claim_nonce(text, timestamptz) TO collections_admin';
  END IF;
END $$;

COMMIT;
