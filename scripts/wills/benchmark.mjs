#!/usr/bin/env node
/** Read-only relevance/latency check on a disposable dev database. */
import { readFileSync } from 'node:fs';
import { neon } from '@neondatabase/serverless';
import { search, explainSearch } from '../../src/lib/wills/server/repository.ts';
import { parseSearchInput } from '../../src/lib/wills/server/input.ts';
import { searchFingerprint } from '../../src/lib/wills/server/cursor.ts';

const url = process.env.WILLS_DEV_DATABASE_URL;
const branch = process.env.WILLS_DEV_BRANCH_ID;
if (!url || !branch || /^(main|primary|prod|production)$/i.test(branch)) {
  console.error('BLOCKED: requires WILLS_DEV_DATABASE_URL and non-production WILLS_DEV_BRANCH_ID.');
  process.exit(2);
}
const sql = neon(url);
const db = { query: (query, params) => sql.query(query, params) };
const countRows = await db.query("SELECT count(*)::int AS count FROM wills_catalogue WHERE revision = (SELECT revision FROM wills_revisions WHERE status = 'active')");
if (Number(countRows[0]?.count) < 10000) {
  console.error('BLOCKED: active dev revision has fewer than 10000 rows.');
  process.exit(2);
}
const fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/wills/golden-queries.json', import.meta.url),'utf8'));
if (fixture.queries.length !== 50) throw new Error('Expected 50 golden queries');
const times = []; const failures = [];
for (const golden of fixture.queries) {
  const input = parseSearchInput(new URL(`https://local/api/wills/search?q=${encodeURIComponent(golden.q)}&limit=24`));
  const fingerprint = await searchFingerprint(input);
  const start = performance.now();
  const result = await search(db,input,fingerprint,null);
  times.push(performance.now() - start);
  const rank = result.items.findIndex(item => item.id === golden.expect.willId) + 1;
  if ((golden.expect.type === 'rank1' && rank !== 1) || (golden.expect.type === 'top5' && (rank < 1 || rank > 5))) failures.push({ id: golden.id, rank });
}
times.sort((a,b)=>a-b);
const p50 = times[Math.ceil(times.length * 0.5)-1];
const p95 = times[Math.ceil(times.length * 0.95)-1];
const explainInput = parseSearchInput(new URL(`https://local/api/wills/search?q=${encodeURIComponent(fixture.queries[0].q)}`));
const explain = await explainSearch(db, explainInput);
const plan = explain[0]?.['QUERY PLAN']?.[0];
const nodeTypes = [];
function walk(node) { if (!node) return; nodeTypes.push(node['Node Type']); for (const child of node.Plans ?? []) walk(child); }
walk(plan?.Plan);
const report = { event:'wills_benchmark', branch, rows:Number(countRows[0].count), queries:times.length, p50Ms:Math.round(p50), p95Ms:Math.round(p95), goldenFailures:failures, explain: { executionMs: plan?.['Execution Time'] ?? null, nodeTypes } };
console.log(JSON.stringify(report));
if (failures.length || p95 > 800) process.exitCode = 1;
