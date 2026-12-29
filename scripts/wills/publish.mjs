#!/usr/bin/env node
/** Explicit dev-only revision switch after separate verification.
 * Bound by ./dev-guard.mjs like the importers: --confirm-dev-branch=<id>,
 * a dev sentinel row, and endpoint/branch/role agreement, or it refuses
 * before any write. */
import { neon } from '@neondatabase/serverless';
import { assertDevDatabase, confirmDevBranchArg } from './dev-guard.mjs';
const revision = Number(process.argv[2]);
const url = process.env.WILLS_DEV_DATABASE_URL;
const branch = process.env.WILLS_DEV_BRANCH_ID;
const confirm = confirmDevBranchArg(process.argv.slice(2));
if (!Number.isSafeInteger(revision) || revision < 1 || !process.argv.includes('--publish-dev') || !url || !branch || !confirm) {
  console.error('Usage: WILLS_DEV_DATABASE_URL=... WILLS_DEV_BRANCH_ID=<dev-branch> node scripts/wills/publish.mjs <revision> --publish-dev --confirm-dev-branch=<dev-branch>');
  process.exit(2);
}
const sql = neon(url);
await assertDevDatabase(sql, { url, branch, confirm });
const staged = await sql.query("SELECT revision FROM wills_revisions WHERE revision = $1 AND status = 'staging'",[revision]);
if (!staged.length) throw new Error('Revision is not staging');
const count = await sql.query('SELECT count(*)::int AS count FROM wills_catalogue WHERE revision = $1',[revision]);
if (Number(count[0].count) < 1) throw new Error('Refusing empty revision');
await sql.transaction([
  sql`UPDATE wills_revisions SET status = 'retired' WHERE status = 'previous'`,
  sql`UPDATE wills_revisions SET status = 'previous' WHERE status = 'active'`,
  sql`UPDATE wills_revisions SET status = 'active', published_at = now() WHERE revision = ${revision} AND status = 'staging'`,
]);
console.log(JSON.stringify({event:'wills_dev_revision_published',revision,rows:Number(count[0].count),branch}));
