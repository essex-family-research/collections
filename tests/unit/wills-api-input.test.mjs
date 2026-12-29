import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSearchInput, InvalidSearchInput } from '../../src/lib/wills/server/input.ts';
import { encodeCursor, decodeCursor, searchFingerprint } from '../../src/lib/wills/server/cursor.ts';

const parse = q => parseSearchInput(new URL(`https://example.test/api/wills/search${q}`));
test('search input is bounded and defaults to relevance for queries', () => {
  assert.equal(parse('?q=%20Fairweather%20').sort, 'relevance');
  assert.equal(parse('').limit, 24);
  assert.equal(parse('?limit=48').limit, 48);
  assert.equal(parse('?century=unknown').century, 'unknown');
  assert.equal(parse('?century=17').century, 17);
  for (const bad of ['?limit=49','?limit=0','?limit=1.2','?q='+'a'.repeat(121),'?sort=bogus','?century=0','?q=a&q=b','?parish=%00','?cursor=garbage','?other=x']) {
    assert.throws(() => parse(bad), InvalidSearchInput, bad);
  }
});
test('ID lookup is exclusive and requires UUID', () => {
  const id = '5f2b1c8e-9d47-4a6b-8c31-2e7a90b5d001';
  assert.equal(parse(`?id=${id}`).id,id);
  assert.throws(() => parse('?id=nope'), InvalidSearchInput);
  assert.throws(() => parse(`?id=${id}&q=x`), InvalidSearchInput);
  assert.throws(() => parse(`?id=${id}&limit=1`), InvalidSearchInput);
});
test('cursor binds to complete query and rejects tampering', async () => {
  const fingerprint = await searchFingerprint(parse('?q=Smith&limit=24'));
  const cursor = encodeCursor({v:1,revision:7,fingerprint,score:42,surname:'smith',year:1700,id:'5f2b1c8e-9d47-4a6b-8c31-2e7a90b5d001'});
  assert.equal(decodeCursor(cursor,fingerprint).revision,7);
  const otherFingerprint = await searchFingerprint(parse('?q=Jones&limit=24'));
  assert.throws(() => decodeCursor(cursor,otherFingerprint),InvalidSearchInput);
  assert.throws(() => decodeCursor('bad',fingerprint),InvalidSearchInput);
});
