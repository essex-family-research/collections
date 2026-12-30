-- Contract step for the QA fixes: revoke the legacy direct-table grants that
-- 003 replaced with views + claim_nonce. Apply ONLY after the code that
-- reads collections.wills_member_* / collections.wills_media_documents and
-- claims nonces via collections.claim_nonce is deployed and verified, and
-- only with explicit owner (Michael) approval for Production. Dev-first.
--
-- After this migration:
--   collections_reader: SELECT on the two member views + EXECUTE claim_nonce.
--                       No catalogue/revisions/documents table access, so no
--                       draft rows and no source_* columns at the DB layer.
--   collections_media:  SELECT on the media view, INSERT audit,
--                       EXECUTE claim_nonce. No catalogue/documents tables.
--   collections_writer: unchanged (importer/publish maintenance, no DELETE).

-- Reader: drop direct catalogue/revision access (drafts + source_*).
REVOKE SELECT ON public.wills_catalogue FROM collections_reader;
REVOKE SELECT ON public.wills_revisions FROM collections_reader;
REVOKE ALL ON public.wills_catalogue FROM collections_reader;
REVOKE ALL ON public.wills_revisions FROM collections_reader;
REVOKE ALL ON collections.wills_documents FROM collections_reader;
REVOKE ALL ON collections.wills_audit FROM collections_reader;
REVOKE ALL ON collections.wills_media_documents FROM collections_reader;
REVOKE ALL ON collections.wills_environment FROM collections_reader;
REVOKE ALL ON collections.wills_identity_nonces FROM collections_reader;
REVOKE CREATE ON SCHEMA public FROM collections_reader;
REVOKE CREATE ON SCHEMA collections FROM collections_reader;

-- Legacy 001 read role, when present: same revocation, no view grant (the
-- split reader login must be a member of collections_reader instead).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'collections_wills_reader') THEN
    REVOKE ALL ON public.wills_catalogue FROM collections_wills_reader;
    REVOKE ALL ON public.wills_revisions FROM collections_wills_reader;
    REVOKE ALL ON collections.wills_documents FROM collections_wills_reader;
  END IF;
END $$;

-- Media: drop direct documents-table access; the view performs the JOIN.
REVOKE SELECT ON collections.wills_documents FROM collections_media;
REVOKE ALL ON collections.wills_documents FROM collections_media;
REVOKE ALL ON public.wills_catalogue FROM collections_media;
REVOKE ALL ON public.wills_revisions FROM collections_media;
REVOKE ALL ON collections.wills_member_catalogue FROM collections_media;
REVOKE ALL ON collections.wills_member_revisions FROM collections_media;
REVOKE ALL ON collections.wills_environment FROM collections_media;
REVOKE ALL ON collections.wills_identity_nonces FROM collections_media;
REVOKE CREATE ON SCHEMA public FROM collections_media;
REVOKE CREATE ON SCHEMA collections FROM collections_media;

-- Nothing for PUBLIC on the private objects, ever.
REVOKE ALL ON collections.wills_documents FROM PUBLIC;
REVOKE ALL ON collections.wills_audit FROM PUBLIC;
REVOKE ALL ON collections.wills_member_catalogue FROM PUBLIC;
REVOKE ALL ON collections.wills_member_revisions FROM PUBLIC;
REVOKE ALL ON collections.wills_media_documents FROM PUBLIC;
REVOKE ALL ON collections.wills_environment FROM PUBLIC;
REVOKE ALL ON collections.wills_identity_nonces FROM PUBLIC;
REVOKE ALL ON FUNCTION collections.claim_nonce(text, timestamptz) FROM PUBLIC;
