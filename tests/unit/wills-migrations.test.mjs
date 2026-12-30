import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const m003 = read("migrations/wills/003_wills_views_and_nonce.sql");
const m004 = read("migrations/wills/004_revoke_legacy_grants.sql");

function viewBody(sql, view) {
  const start = sql.indexOf(`CREATE OR REPLACE VIEW collections.${view}`);
  assert.ok(start >= 0, `${view} must exist`);
  const end = sql.indexOf(";", start);
  return sql.slice(start, end);
}

test("003 member catalogue view: published only, no source_* columns", () => {
  const body = viewBody(m003, "wills_member_catalogue");
  assert.match(body, /WHERE state = 'published'/);
  assert.doesNotMatch(body, /source_/);
  assert.match(m003, /GRANT SELECT ON collections\.wills_member_catalogue TO collections_reader/);
  assert.match(m003, /REVOKE ALL ON collections\.wills_member_catalogue FROM collections_media/);
});

test("003 member revisions view: active/previous only", () => {
  const body = viewBody(m003, "wills_member_revisions");
  assert.match(body, /status IN \('active', 'previous'\)/);
  assert.match(m003, /GRANT SELECT ON collections\.wills_member_revisions TO collections_reader/);
});

test("003 media view performs the published JOIN for the media role", () => {
  const body = viewBody(m003, "wills_media_documents");
  assert.match(body, /JOIN public\.wills_catalogue/);
  assert.match(body, /c\.state = 'published'/);
  assert.match(body, /WHERE d\.state = 'published'/);
  assert.match(m003, /GRANT SELECT ON collections\.wills_media_documents TO collections_media/);
  assert.match(m003, /REVOKE ALL ON collections\.wills_media_documents FROM collections_reader/);
});

test("003 claim_nonce is SECURITY DEFINER with locked search_path, reader+media execute", () => {
  assert.match(m003, /CREATE OR REPLACE FUNCTION collections\.claim_nonce\(p_nonce text, p_expires_at timestamptz\)/);
  assert.match(m003, /SECURITY DEFINER/);
  assert.match(m003, /SET search_path = pg_catalog, collections/);
  assert.match(m003, /ON CONFLICT \(nonce_hash\) DO NOTHING/);
  assert.match(m003, /REVOKE ALL ON FUNCTION collections\.claim_nonce\(text, timestamptz\) FROM PUBLIC/);
  assert.match(m003, /GRANT EXECUTE ON FUNCTION collections\.claim_nonce\(text, timestamptz\)\s+TO collections_reader, collections_media/);
  // Nonce table itself is unreachable for every app role.
  for (const role of ["collections_reader", "collections_media", "collections_writer", "PUBLIC"]) {
    assert.match(m003, new RegExp(`REVOKE ALL ON collections\\.wills_identity_nonces FROM ${role}`));
  }
});

test("003 sentinel table exists with no seeded row", () => {
  assert.match(m003, /CREATE TABLE IF NOT EXISTS collections\.wills_environment/);
  assert.match(m003, /environment IN \('dev', 'production'\)/);
  assert.doesNotMatch(m003, /INSERT INTO collections\.wills_environment/);
  assert.match(m003, /GRANT SELECT ON collections\.wills_environment TO collections_writer/);
});

test("004 revokes legacy reader/media table grants, keeps view+claim path", () => {
  assert.match(m004, /REVOKE ALL ON public\.wills_catalogue FROM collections_reader/);
  assert.match(m004, /REVOKE ALL ON public\.wills_revisions FROM collections_reader/);
  assert.match(m004, /REVOKE ALL ON collections\.wills_documents FROM collections_media/);
  assert.match(m004, /REVOKE ALL ON public\.wills_catalogue FROM collections_media/);
  assert.doesNotMatch(m004, /REVOKE[^;]*wills_member_catalogue FROM collections_reader/);
  assert.doesNotMatch(m004, /REVOKE[^;]*wills_media_documents FROM collections_media/);
  assert.doesNotMatch(m004, /REVOKE[^;]*claim_nonce[^;]*FROM collections_(reader|media)/);
  assert.doesNotMatch(m004, /GRANT/);
});

test("split DB URLs in code, legacy single URL gone, flag enabled in config", () => {
  const search = read("src/pages/api/wills/search.ts");
  const facets = read("src/pages/api/wills/facets.ts");
  const document = read("src/lib/wills/server/document.ts");
  const identity = read("src/lib/wills/server/identity.ts");
  assert.match(search, /WILLS_READER_DATABASE_URL/);
  assert.match(facets, /WILLS_READER_DATABASE_URL/);
  assert.match(document, /WILLS_MEDIA_DATABASE_URL/);
  for (const src of [search, facets, document]) {
    assert.doesNotMatch(src.replace(/WILLS_(READER|MEDIA)_DATABASE_URL/g, ""), /WILLS_DATABASE_URL/);
  }
  assert.doesNotMatch(identity, /seenNonces|new Map/);
  assert.match(identity, /collections\.claim_nonce/);
  const config = read("cloudflare.config.ts");
  assert.match(config, /WILLS_CATALOGUE_ENABLED: bindings\.text\("true"\)/);
});
