#!/usr/bin/env node
/**
 * Wills pilot importer: catalogue rows + document mappings for the
 * collections-owned pilot (flag OFF by default).
 *
 * Dry-run is the default and performs no network or database work. It
 * validates:
 *   - catalogue: the frozen public-manifest rules (see ./manifest.mjs),
 *     default expectation 15 rows;
 *   - documents: default expectation 41 entries, every r2_key under the
 *     `wills/` prefix, a 64-hex sha256, a sane mime/size, willIds that exist
 *     in the catalogue, and every DOCX original in the held list
 *     (state `held`; held originals are never served by the PDF endpoint).
 *
 * `--apply-dev` additionally requires WILLS_DEV_DATABASE_URL,
 * WILLS_DEV_BRANCH_ID, `--confirm-dev-branch=<branch-id>`, and a dev
 * sentinel row in the target database binding endpoint/branch/role
 * (see ./dev-guard.mjs); without all of them it refuses before any write.
 * It creates a
 * staging revision, inserts the rows, flips active/previous in one
 * transaction (same ordering as ./publish.mjs), then upserts
 * collections.wills_documents rows with ON CONFLICT DO NOTHING — it never
 * deletes. If the active revision already carries the same source identities,
 * it is an idempotent no-op report.
 *
 * Usage:
 *   node scripts/wills/import-pilot.mjs <catalogue.json> <documents.json> [--dry-run] [--apply-dev --confirm-dev-branch=<branch-id>] [--rows=N] [--docs=N]
 */
import { readFileSync } from 'node:fs';
import { validateManifest } from './manifest.mjs';
import { assertDevDatabase, confirmDevBranchArg } from './dev-guard.mjs';

const SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIME = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const KEY_PREFIX = 'wills/';
const DOC_STATES = new Set(['published', 'held']);
const DEFAULT_EXPECTED_ROWS = 15;
const DEFAULT_EXPECTED_DOCS = 41;

const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith('--'));
const positional = args.filter((a) => !a.startsWith('--'));
const numFlag = (name, fallback) => {
  const hit = flags.find((f) => f.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const value = Number(hit.slice(name.length + 3));
  if (!Number.isSafeInteger(value) || value < 1) {
    console.error(`Invalid --${name} value.`);
    process.exit(2);
  }
  return value;
};
const apply = flags.includes('--apply-dev');
const dryRun = flags.includes('--dry-run') || !apply;
const expectRows = numFlag('rows', DEFAULT_EXPECTED_ROWS);
const expectDocs = numFlag('docs', DEFAULT_EXPECTED_DOCS);

if (positional.length !== 2) {
  console.error(
    'Usage: node scripts/wills/import-pilot.mjs <catalogue.json> <documents.json> [--dry-run] [--apply-dev --confirm-dev-branch=<branch-id>] [--rows=N] [--docs=N]',
  );
  process.exit(2);
}
if (apply && flags.includes('--dry-run')) {
  console.error('Choose either --dry-run or --apply-dev, not both.');
  process.exit(2);
}

function fail(message) {
  console.error(`pilot import: ${message}`);
  process.exit(1);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (cause) {
    fail(`cannot read ${path}: ${cause.message}`);
  }
}

function asRows(envelope) {
  if (Array.isArray(envelope)) return envelope;
  if (envelope && typeof envelope === 'object' && Array.isArray(envelope.rows)) return envelope.rows;
  return fail('catalogue envelope must be an array or {rows:[...]}');
}

function asDocs(envelope) {
  if (Array.isArray(envelope)) return envelope;
  if (envelope && typeof envelope === 'object' && Array.isArray(envelope.documents)) return envelope.documents;
  return fail('documents envelope must be an array or {documents:[...]}');
}

function validateDocuments(rawDocs, catalogueIds) {
  const docs = asDocs(rawDocs);
  if (docs.length !== expectDocs) {
    fail(`expected ${expectDocs} documents, found ${docs.length}`);
  }
  const keys = new Set();
  for (const [index, doc] of docs.entries()) {
    const at = `document ${index}`;
    if (!doc || typeof doc !== 'object') fail(`${at}: not an object`);
    if (!UUID.test(String(doc.willId ?? ''))) fail(`${at}: willId is not a UUID`);
    if (!catalogueIds.has(String(doc.willId))) fail(`${at}: willId not present in catalogue`);
    const key = String(doc.r2Key ?? '');
    if (!key.startsWith(KEY_PREFIX) || key.length <= KEY_PREFIX.length) {
      fail(`${at}: r2Key must be under ${KEY_PREFIX}`);
    }
    if (keys.has(key)) fail(`${at}: duplicate r2Key`);
    keys.add(key);
    if (!SHA256.test(String(doc.sha256 ?? '').toLowerCase())) {
      fail(`${at}: sha256 must be 64 lowercase hex characters`);
    }
    const size = doc.sizeBytes;
    if (!Number.isSafeInteger(size) || size < 0) fail(`${at}: sizeBytes must be a non-negative integer`);
    const mime = String(doc.mime ?? '');
    if (!MIME.test(mime)) fail(`${at}: invalid mime`);
    const originalName = doc.originalName;
    if (originalName !== null && originalName !== undefined && typeof originalName !== 'string') {
      fail(`${at}: originalName must be a string or null`);
    }
    const state = doc.state === undefined ? 'published' : doc.state;
    if (!DOC_STATES.has(state)) fail(`${at}: state must be published or held`);
    const isDocx = mime === DOCX_MIME || (typeof originalName === 'string' && /\.docx$/i.test(originalName));
    if (isDocx && state !== 'held') {
      fail(`${at}: DOCX originals must be in the held list (state "held")`);
    }
  }
  return { docs, heldDocs: docs.filter((d) => (d.state ?? 'published') === 'held').length };
}

const cataloguePath = positional[0];
const documentsPath = positional[1];

// --- validate (always, before any --apply-dev side effect) --------------------
let rows;
try {
  rows = validateManifest({ rows: asRows(readJson(cataloguePath)) });
} catch (cause) {
  fail(`catalogue: ${cause.message}`);
}
if (rows.length !== expectRows) fail(`expected ${expectRows} catalogue rows, found ${rows.length}`);
const catalogueIds = new Set(rows.map((r) => String(r.id)));
const { heldDocs } = validateDocuments(readJson(documentsPath), catalogueIds);

const report = {
  event: dryRun ? 'wills_pilot_validated' : 'wills_pilot_applying',
  mode: dryRun ? 'dry-run' : 'apply-dev',
  rows: rows.length,
  documents: expectDocs,
  heldDocs,
};
console.log(JSON.stringify(report));
if (dryRun) process.exit(0);

// --- apply-dev ----------------------------------------------------------------
const url = process.env.WILLS_DEV_DATABASE_URL;
const branch = process.env.WILLS_DEV_BRANCH_ID;
const confirm = confirmDevBranchArg(args);
if (!url || !branch || !confirm) {
  console.error('Apply requires WILLS_DEV_DATABASE_URL, WILLS_DEV_BRANCH_ID and --confirm-dev-branch=<branch-id>.');
  process.exit(2);
}

const { neon } = await import('@neondatabase/serverless');
const sql = neon(url);
// Bind endpoint/branch/role to the dev sentinel row before any write.
await assertDevDatabase(sql, { url, branch, confirm });

const identityKey = (archive, reference, sourceRecordId) =>
  JSON.stringify([archive, reference, sourceRecordId].map((v) => String(v).trim().toLowerCase()));

// Idempotency: if the active revision already carries exactly these source
// identities, report a no-op and touch nothing.
const active = await sql.query(
  "SELECT revision FROM wills_revisions WHERE status = 'active' ORDER BY revision DESC LIMIT 1",
);
if (active.length) {
  const existing = await sql.query(
    'SELECT source_archive, source_reference, source_record_id FROM wills_catalogue WHERE revision = $1',
    [active[0].revision],
  );
  const existingKeys = new Set(
    existing.map((r) => identityKey(r.source_archive, r.source_reference, r.source_record_id)),
  );
  const wantedKeys = rows.map((r) => identityKey(r.sourceId.archive, r.sourceId.reference, r.sourceId.sourceRecordId));
  const sameSize = existingKeys.size === wantedKeys.length;
  const allPresent = wantedKeys.every((key) => existingKeys.has(key));
  if (sameSize && allPresent) {
    console.log(
      JSON.stringify({
        event: 'wills_pilot_noop',
        revision: active[0].revision,
        rows: rows.length,
        reason: 'active revision already holds these source identities',
        branch,
      }),
    );
    process.exit(0);
  }
}

// Stable UUID guard against silent re-keying of an existing source identity.
if (active.length) {
  const existing = await sql.query(
    'SELECT id, source_archive, source_reference, source_record_id FROM wills_catalogue WHERE revision = $1',
    [active[0].revision],
  );
  const bySource = new Map(
    existing.map((r) => [identityKey(r.source_archive, r.source_reference, r.source_record_id), r.id]),
  );
  for (const row of rows) {
    const oldId = bySource.get(identityKey(row.sourceId.archive, row.sourceId.reference, row.sourceId.sourceRecordId));
    if (oldId && String(oldId) !== String(row.id)) {
      fail(`stable UUID mismatch for source identity of ${row.id}`);
    }
  }
}

// 1. Stage the new revision (invisible until the flip below).
const revisionResult = await sql.query(
  "INSERT INTO wills_revisions (status) VALUES ('staging') RETURNING revision",
);
const revision = revisionResult[0].revision;

// 2. Insert catalogue rows in bounded batches (no deletes, ever).
const batchSize = 250;
for (let start = 0; start < rows.length; start += batchSize) {
  const batch = rows.slice(start, start + batchSize).map((r) => ({
    id: r.id,
    source_archive: r.sourceId.archive,
    source_reference: r.sourceId.reference,
    source_record_id: r.sourceId.sourceRecordId,
    surname: r.surname,
    first_name: r.firstName ?? null,
    year: r.year ?? null,
    parish: r.parish ?? null,
    occupation: r.occupation ?? null,
    county: r.county ?? null,
    archive: r.archive ?? null,
    reference: r.reference ?? null,
    state: r.state,
    has_pdf: r.hasPdf,
  }));
  await sql.query(
    `INSERT INTO wills_catalogue (revision,id,source_archive,source_reference,source_record_id,surname,first_name,year,parish,occupation,county,archive,reference,state,has_pdf)
     SELECT $1, x.id, x.source_archive, x.source_reference, x.source_record_id, x.surname, x.first_name, x.year, x.parish, x.occupation, x.county, x.archive, x.reference, x.state, x.has_pdf
     FROM jsonb_to_recordset($2::jsonb) AS x(id uuid,source_archive text,source_reference text,source_record_id text,surname text,first_name text,year int,parish text,occupation text,county text,archive text,reference text,state text,has_pdf boolean)`,
    [revision, JSON.stringify(batch)],
  );
}

// 3. Flip active/previous atomically — same ordering as ./publish.mjs.
await sql.transaction([
  sql`UPDATE wills_revisions SET status = 'retired' WHERE status = 'previous'`,
  sql`UPDATE wills_revisions SET status = 'previous' WHERE status = 'active'`,
  sql`UPDATE wills_revisions SET status = 'active', published_at = now() WHERE revision = ${revision} AND status = 'staging'`,
]);

// 4. Document mappings: insert only; ON CONFLICT keeps reruns harmless.
const rawDocs = asDocs(readJson(documentsPath));
for (let start = 0; start < rawDocs.length; start += batchSize) {
  const batch = rawDocs.slice(start, start + batchSize).map((d) => ({
    will_id: d.willId,
    r2_key: d.r2Key,
    mime: d.mime,
    size_bytes: d.sizeBytes,
    sha256: String(d.sha256).toLowerCase(),
    original_name: d.originalName ?? null,
    state: d.state ?? 'published',
  }));
  await sql.query(
    `INSERT INTO collections.wills_documents (will_id, r2_key, mime, size_bytes, sha256, original_name, state)
     SELECT x.will_id, x.r2_key, x.mime, x.size_bytes, x.sha256, x.original_name, x.state
     FROM jsonb_to_recordset($1::jsonb) AS x(will_id uuid, r2_key text, mime text, size_bytes bigint, sha256 text, original_name text, state text)
     ON CONFLICT (r2_key) DO NOTHING`,
    [JSON.stringify(batch)],
  );
}

console.log(
  JSON.stringify({
    event: 'wills_pilot_applied',
    revision,
    rows: rows.length,
    documents: rawDocs.length,
    heldDocs,
    branch,
  }),
);
