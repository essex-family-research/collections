-- Dev-first, expand-only migration. Apply with a migration role on a disposable
-- Neon branch/local PostgreSQL, then verify grants before any production use.
-- Never run against Production from a Pull Request workflow.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS wills_revisions (
  revision integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  status text NOT NULL DEFAULT 'staging' CHECK (status IN ('staging','active','previous','retired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS wills_one_active_revision ON wills_revisions (status) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS wills_one_previous_revision ON wills_revisions (status) WHERE status = 'previous';

CREATE TABLE IF NOT EXISTS wills_catalogue (
  revision integer NOT NULL REFERENCES wills_revisions(revision) ON DELETE RESTRICT,
  id uuid NOT NULL,
  source_archive text NOT NULL,
  source_reference text NOT NULL,
  source_record_id text NOT NULL,
  surname text NOT NULL CHECK (length(trim(surname)) > 0),
  first_name text,
  year integer CHECK (year BETWEEN 1 AND 9999),
  century integer GENERATED ALWAYS AS (CASE WHEN year IS NULL THEN NULL ELSE ((year - 1) / 100 + 1) END) STORED,
  parish text,
  occupation text,
  county text,
  archive text,
  reference text,
  state text NOT NULL CHECK (state IN ('draft','published')),
  has_pdf boolean NOT NULL DEFAULT false,
  PRIMARY KEY (revision,id),
  UNIQUE (revision,source_archive,source_reference,source_record_id)
);
CREATE INDEX IF NOT EXISTS wills_cat_published_surname ON wills_catalogue (revision, lower(surname), id) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_published_year ON wills_catalogue (revision,year,id) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_published_parish ON wills_catalogue (revision,parish) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_published_archive ON wills_catalogue (revision,archive) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_published_century ON wills_catalogue (revision,century) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_surname_trgm ON wills_catalogue USING gin (lower(surname) gin_trgm_ops) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_first_name_trgm ON wills_catalogue USING gin (lower(coalesce(first_name,'')) gin_trgm_ops) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_parish_trgm ON wills_catalogue USING gin (lower(coalesce(parish,'')) gin_trgm_ops) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_county_trgm ON wills_catalogue USING gin (lower(coalesce(county,'')) gin_trgm_ops) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_archive_trgm ON wills_catalogue USING gin (lower(coalesce(archive,'')) gin_trgm_ops) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_occupation_trgm ON wills_catalogue USING gin (lower(coalesce(occupation,'')) gin_trgm_ops) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_display_name_trgm ON wills_catalogue USING gin (lower(surname || ', ' || coalesce(first_name,'')) gin_trgm_ops) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_full_name_trgm ON wills_catalogue USING gin (lower(trim(coalesce(first_name,'') || ' ' || surname)) gin_trgm_ops) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS wills_cat_reference_trgm ON wills_catalogue USING gin (lower(coalesce(reference,'')) gin_trgm_ops) WHERE state = 'published';

-- Private mapping is never queried by the collections search role. The
-- platform's own migration/role policy must authorize access explicitly.
CREATE TABLE IF NOT EXISTS wills_documents (
  will_id uuid PRIMARY KEY,
  r2_key text NOT NULL UNIQUE CHECK (length(r2_key) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON wills_documents FROM PUBLIC;

-- Optional pre-created read role. Do not create/change a production role here.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'collections_wills_reader') THEN
    GRANT SELECT ON wills_catalogue, wills_revisions TO collections_wills_reader;
    REVOKE ALL ON wills_documents FROM collections_wills_reader;
  END IF;
END $$;
