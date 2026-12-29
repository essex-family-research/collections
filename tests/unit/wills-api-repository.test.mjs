import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSearchInput } from '../../src/lib/wills/server/input.ts';
import { search, facets } from '../../src/lib/wills/server/repository.ts';

const id = '5f2b1c8e-9d47-4a6b-8c31-2e7a90b5d001';
const row = { id, surname:'Fairweather', firstName:'Martha', year:1603, century:17, parish:'St Margaret\'s',occupation:'Weaver',county:'Essex',archive:'Essex Record Office',reference:'EX/DP/1603/142',hasPdf:true, score:100 };
const input = q => parseSearchInput(new URL(`https://example.test/api/wills/search${q}`));
test('lookup by ID returns only public columns and always requires published state', async () => {
  const queries=[];
  const db={query:async (sql,params) => {queries.push({sql,params}); return sql.startsWith('SELECT revision') ? [{revision:1}] : [row];}};
  const result=await search(db,input(`?id=${id}`),'fingerprint',null);
  assert.equal(result.total,1);
  assert.deepEqual(Object.keys(result.items[0]).sort(), ['archive','century','county','firstName','hasPdf','id','occupation','parish','reference','surname','year'].sort());
  assert.match(queries[1].sql,/state = 'published'/);
  assert.doesNotMatch(queries[1].sql,/r2_key|wills_documents/i);
  const missing={query:async sql => sql.startsWith('SELECT revision') ? [{revision:1}] : []};
  assert.deepEqual(await search(missing,input(`?id=${id}`),'fingerprint',null),{items:[],nextCursor:null,total:0});
});
test('normal search count/page SQL excludes drafts and uses bounded limit', async () => {
  const queries=[];
  const db={query:async (sql,params) => {queries.push({sql,params}); if(sql.startsWith('SELECT revision')) return [{revision:1}]; if(sql.includes('count(*)::int AS total')) return [{total:1}]; return [row];}};
  const result=await search(db,input('?q=Fairweather&limit=2'),'fingerprint',null);
  assert.equal(result.total,1);
  assert.equal(result.items[0].surname,'Fairweather');
  assert.ok(queries.slice(1).every(q=>q.sql.includes("state = 'published'")));
  assert.equal(queries.at(-1).params.at(-1),3);
});
test('facets count only published rows', async () => {
  const db={query:async sql=>sql.startsWith('SELECT revision')?[{revision:2}]:[{facet:'century',value:'unknown',count:4}]};
  assert.deepEqual((await facets(db)).century,[{value:'unknown',count:4}]);
});
test('unknown century uses safe cast and display-name forms get exact score', async () => {
  const queries=[];
  const db={query:async (sql,params) => {queries.push({sql,params}); if(sql.startsWith('SELECT revision')) return [{revision:1}]; if(sql.includes('count(*)::int AS total')) return [{total:0}]; return [];}};
  await search(db,input('?q=Fairweather%2C%20Martha&century=unknown'),'fingerprint',null);
  const sql=queries.at(-1).sql;
  assert.match(sql,/nullif\(\$7,'unknown'\)::int/);
  assert.match(sql,/lower\(surname \|\| ', ' \|\| coalesce\(first_name,''\)\) = \$2/);
  assert.equal(queries.at(-1).params[6],'unknown');
});
