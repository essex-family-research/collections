-- Dev-first, expand-only companion to 001_expand.sql (pilot, flag OFF by
-- default). Apply with a migration role on a disposable Neon branch or local
-- PostgreSQL, then verify grants before any production use. Never run against
-- Production from a Pull Request workflow. Production application is gated on
-- explicit owner (Michael) approval together with the release checklist in
-- docs/wills/identity-contract notes.
--
-- Schema split:
--   public.wills_catalogue / public.wills_revisions  -> member-visible (001)
--   collections.wills_documents / collections.wills_audit -> collections-owned
--     private mapping and access audit (002)

CREATE SCHEMA IF NOT EXISTS collections;

CREATE TABLE IF NOT EXISTS collections.wills_documents (
  will_id uuid NOT NULL,
  r2_key text NOT NULL UNIQUE CHECK (length(r2_key) > 0),
  mime text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  sha256 text,
  original_name text,
  state text NOT NULL DEFAULT 'published' CHECK (state IN ('published', 'held')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (will_id, r2_key)
);

CREATE TABLE IF NOT EXISTS collections.wills_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_sub text,
  will_id uuid,
  action text,
  status integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON collections.wills_documents FROM PUBLIC;
REVOKE ALL ON collections.wills_audit FROM PUBLIC;

-- Roles are cluster-wide: create them only when absent and only ever as
-- NOLOGIN role members. Never store credentials here. Creating roles requires
-- CREATEROLE on the dev cluster; on a shared/production cluster the owner
-- pre-creates them and this block becomes a no-op.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'collections_reader') THEN
    CREATE ROLE collections_reader NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'collections_media') THEN
    CREATE ROLE collections_media NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'collections_writer') THEN
    CREATE ROLE collections_writer NOLOGIN;
  END IF;
END $$;

-- reader: member catalogue metadata only. Never the private document mapping.
GRANT USAGE ON SCHEMA public TO collections_reader;
GRANT SELECT ON public.wills_catalogue, public.wills_revisions TO collections_reader;
REVOKE ALL ON collections.wills_documents FROM collections_reader;
REVOKE ALL ON collections.wills_audit FROM collections_reader;
REVOKE ALL ON public.wills_documents FROM collections_reader;

-- media: resolve document records (r2_key, mime, size) and append audit rows.
-- No catalogue writes, no revocation of reader metadata access needed here.
GRANT USAGE ON SCHEMA collections TO collections_media;
GRANT SELECT ON collections.wills_documents TO collections_media;
GRANT INSERT ON collections.wills_audit TO collections_media;

-- writer: import/publish maintenance. SELECT/INSERT/UPDATE only — NO DELETE
-- anywhere, so a published row can never be quietly removed.
GRANT USAGE ON SCHEMA public, collections TO collections_writer;
GRANT SELECT, INSERT, UPDATE ON public.wills_catalogue, public.wills_revisions TO collections_writer;
GRANT SELECT, INSERT, UPDATE ON collections.wills_documents TO collections_writer;
GRANT INSERT ON collections.wills_audit TO collections_writer;
