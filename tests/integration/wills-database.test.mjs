import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neon } from '@neondatabase/serverless';
import { search, facets } from '../../src/lib/wills/server/repository.ts';
import { parseSearchInput } from '../../src/lib/wills/server/input.ts';
const url = process.env.WILLS_DEV_DATABASE_URL;
const branch = process.env.WILLS_DEV_BRANCH_ID;
const available = Boolean(url && branch && !/^(main|primary|prod|production)$/i.test(branch));
const db = available ? { query: (q,p) => neon(url).query(q,p) } : null;
test('dev DB: published-only search/facets via member views, role grant matrix', async () => {
  if (!available) throw new Error('BLOCKED: database integration requires a disposable non-production Neon branch; never use Production credentials');
  const input = parseSearchInput(new URL('https://local/api/wills/search?q=Fairweather'));
  const result = await search(db,input,'fixture',null);
  assert.ok(result.items.every(item => !('r2Key' in item) && !('state' in item)));
  const f = await facets(db);
  assert.ok(Array.isArray(f.century));
  // Grant matrix after migrations 003+004 (checked for the roles, not the
  // connecting login, which may be the dev owner).
  const priv = async (role, object, privilege) => {
    const rows = await db.query(
      "SELECT has_table_privilege($1, $2, $3) AS permitted", [role, object, privilege]);
    return rows[0].permitted;
  };
  assert.equal(await priv('collections_reader', 'collections.wills_member_catalogue', 'SELECT'), true);
  assert.equal(await priv('collections_reader', 'collections.wills_member_revisions', 'SELECT'), true);
  assert.equal(await priv('collections_reader', 'public.wills_catalogue', 'SELECT'), false, 'reader must not reach draft/source_* table');
  assert.equal(await priv('collections_reader', 'collections.wills_documents', 'SELECT'), false);
  assert.equal(await priv('collections_reader', 'collections.wills_media_documents', 'SELECT'), false);
  assert.equal(await priv('collections_media', 'collections.wills_media_documents', 'SELECT'), true);
  assert.equal(await priv('collections_media', 'collections.wills_documents', 'SELECT'), false, 'media uses the view, not the table');
  assert.equal(await priv('collections_media', 'public.wills_catalogue', 'SELECT'), false);
  assert.equal(await priv('collections_media', 'collections.wills_member_catalogue', 'SELECT'), false);
  const fn = await db.query(
    `SELECT has_function_privilege('collections_reader', 'collections.claim_nonce(text, timestamptz)', 'EXECUTE') AS reader,
            has_function_privilege('collections_media', 'collections.claim_nonce(text, timestamptz)', 'EXECUTE') AS media,
            has_function_privilege('public', 'collections.claim_nonce(text, timestamptz)', 'EXECUTE') AS pub`);
  assert.deepEqual([fn[0].reader, fn[0].media, fn[0].pub], [true, true, false]);
  // Draft rows are absent from the reader view at the DB layer.
  const drafts = await db.query(
    "SELECT count(*)::int AS n FROM collections.wills_member_catalogue WHERE state <> 'published'");
  assert.equal(drafts[0].n, 0);
});
