#!/usr/bin/env node
/** Dev-branch staging importer. Never publishes or changes production data.
 * Writes are bound by ./dev-guard.mjs: --confirm-dev-branch=<branch-id>,
 * a dev sentinel row in the target database, and endpoint/branch/role
 * agreement. Without all of them it refuses before any write. */
import { neon } from '@neondatabase/serverless';
import { readManifest } from './manifest.mjs';
import { assertDevDatabase, confirmDevBranchArg } from './dev-guard.mjs';

const args = process.argv.slice(2);
const file = args[0];
const apply = args.includes('--apply-dev');
const confirm = confirmDevBranchArg(args);
if (!file || args.some((x,i) => i > 0 && x !== '--apply-dev' && !x.startsWith('--confirm-dev-branch='))) {
  console.error('Usage: node scripts/wills/import.mjs <manifest.json> [--apply-dev --confirm-dev-branch=<branch-id>]');
  process.exit(2);
}
const rows = readManifest(file);
console.log(JSON.stringify({ event: 'wills_import_validated', rows: rows.length, mode: apply ? 'apply-dev' : 'dry-run' }));
if (!apply) process.exit(0);
const url = process.env.WILLS_DEV_DATABASE_URL;
const branch = process.env.WILLS_DEV_BRANCH_ID;
if (!url || !branch) {
  console.error('Apply requires WILLS_DEV_DATABASE_URL, WILLS_DEV_BRANCH_ID and --confirm-dev-branch=<branch-id>.');
  process.exit(2);
}
const sql = neon(url);
await assertDevDatabase(sql, { url, branch, confirm });
// A revision stays invisible until another, separately reviewed publish step.
const active = await sql.query("SELECT revision FROM wills_revisions WHERE status = 'active' ORDER BY revision DESC LIMIT 1");
const existing = active.length ? await sql.query('SELECT id,source_archive,source_reference,source_record_id FROM wills_catalogue WHERE revision = $1', [active[0].revision]) : [];
const bySource = new Map(existing.map(r => [JSON.stringify([r.source_archive,r.source_reference,r.source_record_id].map(s => s.trim().toLowerCase())), r.id]));
for (const row of rows) {
  const key = JSON.stringify([row.sourceId.archive,row.sourceId.reference,row.sourceId.sourceRecordId].map(s => s.trim().toLowerCase()));
  const oldId = bySource.get(key);
  if (oldId && oldId !== row.id) throw new Error('Stable UUID mismatch for existing source identity');
}
const revisionResult = await sql.query("INSERT INTO wills_revisions(status) VALUES ('staging') RETURNING revision");
const revision = revisionResult[0].revision;
const batchSize = 250;
for (let start = 0; start < rows.length; start += batchSize) {
  const batch = rows.slice(start,start + batchSize).map(r => ({ id:r.id, source_archive:r.sourceId.archive, source_reference:r.sourceId.reference, source_record_id:r.sourceId.sourceRecordId, surname:r.surname, first_name:r.firstName ?? null, year:r.year ?? null, parish:r.parish ?? null, occupation:r.occupation ?? null, county:r.county ?? null, archive:r.archive ?? null, reference:r.reference ?? null, state:r.state, has_pdf:r.hasPdf }));
  await sql.query(`INSERT INTO wills_catalogue (revision,id,source_archive,source_reference,source_record_id,surname,first_name,year,parish,occupation,county,archive,reference,state,has_pdf)
    SELECT $1, x.id, x.source_archive, x.source_reference, x.source_record_id, x.surname, x.first_name, x.year, x.parish, x.occupation, x.county, x.archive, x.reference, x.state, x.has_pdf
    FROM jsonb_to_recordset($2::jsonb) AS x(id uuid,source_archive text,source_reference text,source_record_id text,surname text,first_name text,year int,parish text,occupation text,county text,archive text,reference text,state text,has_pdf boolean)`, [revision, JSON.stringify(batch)]);
}
console.log(JSON.stringify({ event: 'wills_import_staged', revision, rows: rows.length, branch }));
