import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neon } from '@neondatabase/serverless';
import { search, facets } from '../../src/lib/wills/server/repository.ts';
import { parseSearchInput } from '../../src/lib/wills/server/input.ts';
const url = process.env.WILLS_DEV_DATABASE_URL;
const branch = process.env.WILLS_DEV_BRANCH_ID;
const available = Boolean(url && branch && !/^(main|primary|prod|production)$/i.test(branch));
const db = available ? { query: (q,p) => neon(url).query(q,p) } : null;
test('dev DB: published-only search, facets, and private-key role denial', { skip: !available && 'BLOCKED: no disposable dev PostgreSQL/Neon branch; never use Production credentials' }, async () => {
  const input = parseSearchInput(new URL('https://local/api/wills/search?q=Fairweather'));
  const result = await search(db,input,'fixture',null);
  assert.ok(result.items.every(item => !('r2Key' in item) && !('state' in item)));
  const f = await facets(db);
  assert.ok(Array.isArray(f.century));
  const priv = await db.query("SELECT has_table_privilege(current_user, 'wills_documents', 'SELECT') AS permitted");
  assert.equal(priv[0].permitted,false,'collections read role must not SELECT private mapping');
});
