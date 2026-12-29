#!/usr/bin/env node
/**
 * Deterministic synthetic Wills dataset + golden-query generator.
 * OpenSpec `build-wills-library` task 1.3.
 *
 * The generator is seeded; the same seed always yields byte-identical output.
 * Golden queries reference fixed "anchor" records embedded in every dataset,
 * so ranking expectations survive regeneration.
 *
 * Usage:
 *   node scripts/fixtures/generate-wills-dataset.mjs \
 *     [--rows 10000] \
 *     [--out .muse/fixtures/wills-dataset-10k.json] \
 *     [--goldens tests/fixtures/wills/golden-queries.json]
 *
 * Pure Node built-ins only — no dependencies.
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");

export const SEED = "wills-10k-v1";
export const DEFAULT_ROWS = 10000;
export const SCHEMA = "essex-collections.wills.dataset.v1";
export const GOLDEN_SCHEMA = "essex-collections.wills.golden.v1";

// --- Anchors (stable records every golden query targets) --------------------

const ARCHIVE_NAMES = {
  EX: "Essex Record Office",
  SF: "Suffolk History Centre",
  NR: "Norfolk Record Office",
  KH: "Kent History Centre",
};

export const ANCHORS = [
  { id: "a1000000-0000-4000-8000-000000000001", surname: "Fairweather", firstName: "Martha", year: 1603, parish: "St Margaret's", occupation: "Weaver", county: "Essex", code: "EX", seq: 142, hasPdf: true, typo: "Fairweathr" },
  { id: "a1000000-0000-4000-8000-000000000002", surname: "Blackhall", firstName: "Thomas", year: 1655, parish: "All Saints", occupation: "Cooper", county: "Suffolk", code: "SF", seq: 217, hasPdf: true, typo: "Blackhal" },
  { id: "a1000000-0000-4000-8000-000000000003", surname: "Coldwell", firstName: "Elizabeth", year: 1701, parish: "St Mary Magdalen", occupation: "Schoolmistress", county: "Essex", code: "EX", seq: 58, hasPdf: true, typo: "Coldwel" },
  { id: "a1000000-0000-4000-8000-000000000004", surname: "Eastgate", firstName: "William", year: 1588, parish: "St Gregory's", occupation: "Mariner", county: "Kent", code: "KH", seq: 311, hasPdf: false, typo: "Eastgat" },
  { id: "a1000000-0000-4000-8000-000000000005", surname: "Fenwick", firstName: "Alice", year: 1733, parish: "St Peter's", occupation: "Milliner", county: "Norfolk", code: "NR", seq: 94, hasPdf: true, typo: "Fenwic" },
  { id: "a1000000-0000-4000-8000-000000000006", surname: "Grantham", firstName: "John", year: 1677, parish: "Holy Trinity", occupation: "Blacksmith", county: "Suffolk", code: "SF", seq: 163, hasPdf: true, typo: "Granthan" },
  { id: "a1000000-0000-4000-8000-000000000007", surname: "Hartwell", firstName: "Rose", year: 1642, parish: "St Nicholas", occupation: "Seamstress", county: "Essex", code: "EX", seq: 226, hasPdf: true, typo: "Hartwel" },
  { id: "a1000000-0000-4000-8000-000000000008", surname: "Ingelow", firstName: "Henry", year: 1750, parish: "St Michael's", occupation: "Wheelwright", county: "Norfolk", code: "NR", seq: 75, hasPdf: true, typo: "Ingelo" },
  { id: "a1000000-0000-4000-8000-000000000009", surname: "Kingsley", firstName: "Joan", year: 1619, parish: "St Andrew's", occupation: "Servant", county: "Kent", code: "KH", seq: 188, hasPdf: true, typo: "Kingsly" },
  { id: "a1000000-0000-4000-8000-000000000010", surname: "Lomax", firstName: "Robert", year: 1690, parish: "St Helen's", occupation: "Butcher", county: "Essex", code: "EX", seq: 132, hasPdf: true, typo: "Loman" },
  { id: "a1000000-0000-4000-8000-000000000011", surname: "Merrick", firstName: "Anne", year: 1725, parish: "St James", occupation: "Innkeeper", county: "Suffolk", code: "SF", seq: 47, hasPdf: true, typo: null },
  { id: "a1000000-0000-4000-8000-000000000012", surname: "Northcote", firstName: "Peter", year: 1666, parish: "St Thomas", occupation: "Fuller", county: "Norfolk", code: "NR", seq: 290, hasPdf: false, typo: null },
].map((a) => ({
  ...a,
  reference: `${a.code}/DP/${a.year}/${String(a.seq).padStart(3, "0")}`,
  archive: ARCHIVE_NAMES[a.code],
  state: "published",
  sourceId: {
    archive: a.code,
    reference: `${a.code}/DP/${a.year}/${String(a.seq).padStart(3, "0")}`,
    sourceRecordId: `${a.code}-${a.year}-A${String(a.seq).padStart(5, "0")}`,
  },
  century: Math.floor((a.year - 1) / 100) + 1,
}));

/** Surname-prefix golden queries that are not a plain slice(0, 5). */
const PREFIX_OVERRIDES = { Lomax: "Loma", Ingelow: "Ingel" };

// --- Filler pools -----------------------------------------------------------
// Must never collide with anchors: no anchor surname, and no surname starting
// with any golden prefix (asserted at generation time).

const FILLER_SURNAMES = [
  "Abbott", "Acaster", "Ashby", "Barrow", "Bellamy", "Beswick", "Blunt",
  "Braybrook", "Carver", "Childs", "Colby", "Cresswell", "Crompton",
  "Daventry", "Demaine", "Draper", "Duffield", "Eastwood", "Elkington",
  "Everley", "Farrow", "Ferrers", "Fossett", "Gainsford", "Gilpin",
  "Hallowby", "Handley", "Isham", "Jephcott", "Kelsall", "Lambourne",
  "Marchant", "Mawson", "Nickols", "Orrell", "Pardoe", "Ramsbottom",
  "Selby", "Thistlewood", "Underwood", "Vellacott", "Waddingham", "Yeardley",
];

const FILLER_FIRST_NAMES = [
  "Agnes", "Alice", "Amos", "Anne", "Arthur", "Barbara", "Beatrice",
  "Catherine", "Charles", "Daniel", "Dorothy", "Edmund", "Edith", "Edward",
  "Eleanor", "Elizabeth", "Francis", "Frederick", "George", "Grace", "Hannah",
  "Harold", "Hester", "Hugh", "Isabel", "James", "Jane", "Joan", "John",
  "Katherine", "Margaret", "Martha", "Mary", "Matthew", "Oliver", "Peter",
  "Philippa", "Richard", "Robert", "Rose", "Samuel", "Sarah", "Simon",
  "Susan", "Thomas", "Walter", "William",
];

const FILLER_PARISHES = [
  "St Aldate's", "St Benedict", "St Clement", "St Edmund", "St Faith",
  "St Giles", "St Ildephonsus", "St John Baptist", "St Lawrence",
  "St Mary le Tower", "St Peter ad Vincula", "St Saviour", "St Stephen",
  "All Souls", "Holy Rood", "St Botolph", "St Cross", "St Dunstan",
];

const FILLER_OCCUPATIONS = [
  "Apothecary", "Bailiff", "Baker", "Brickmaker", "Carrier", "Cordwainer",
  "Farmer", "Fisherman", "Glover", "Haberdasher", "Joiner", "Labourer",
  "Maltster", "Mercery", "Ropemaker", "Sadler", "Tanner", "Turner",
  "Weaver", "Yeoman",
];

const FILLER_COUNTIES = ["Essex", "Suffolk", "Norfolk", "Kent"];

const FORBIDDEN_KEYS = [
  "r2Key", "objectKey", "storageKey", "pdfUrl", "secret", "token",
  "email", "memberId", "sessionId",
];

// --- Deterministic PRNG -----------------------------------------------------

function xmur3(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return function () {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRandom(seed) {
  return mulberry32(xmur3(seed)());
}

// --- Helpers ----------------------------------------------------------------

function pick(rnd, pool) {
  return pool[Math.floor(rnd() * pool.length)];
}

function randomUuid(rnd) {
  const hex = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) out += "-";
    else if (i === 14) out += "4";
    else if (i === 19) out += hex[8 + Math.floor(rnd() * 4)]; // variant 8..b
    else out += hex[Math.floor(rnd() * 16)];
  }
  return out;
}

export function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[m][n];
}

export function goldenPrefixes() {
  return ANCHORS.slice(0, 10).map(
    (a) => PREFIX_OVERRIDES[a.surname] ?? a.surname.slice(0, 5),
  );
}

// --- Dataset ----------------------------------------------------------------

export function generateDataset(rows = DEFAULT_ROWS, seed = SEED) {
  if (rows < ANCHORS.length) throw new Error("rows must fit all anchors");
  const rnd = makeRandom(seed);
  const data = [];

  for (const a of ANCHORS) {
    data.push({
      id: a.id,
      sourceId: a.sourceId,
      surname: a.surname,
      firstName: a.firstName,
      year: a.year,
      century: a.century,
      parish: a.parish,
      occupation: a.occupation,
      county: a.county,
      archive: a.archive,
      reference: a.reference,
      state: a.state,
      hasPdf: a.hasPdf,
    });
  }

  const fillerCount = rows - ANCHORS.length;
  for (let i = 0; i < fillerCount; i++) {
    const code = ["EX", "SF", "NR", "KH"][Math.floor(rnd() * 4)];
    const year = 1550 + Math.floor(rnd() * 251); // 1550..1800
    const seq = 1000 + i; // anchors use seq < 1000 → refs stay unique
    const reference = `${code}/DP/${year}/${String(seq).padStart(3, "0")}`;
    const archive = rnd() < 0.05 ? null : ARCHIVE_NAMES[code];
    const state = rnd() < 0.06 ? "draft" : "published";
    data.push({
      id: randomUuid(rnd),
      sourceId: {
        archive: code,
        reference,
        sourceRecordId: `${code}-${year}-R${String(i).padStart(5, "0")}`,
      },
      surname: pick(rnd, FILLER_SURNAMES),
      firstName: rnd() < 0.08 ? null : pick(rnd, FILLER_FIRST_NAMES),
      year: rnd() < 0.08 ? null : year,
      century: null, // recomputed below
      parish: rnd() < 0.1 ? null : pick(rnd, FILLER_PARISHES),
      occupation: rnd() < 0.12 ? null : pick(rnd, FILLER_OCCUPATIONS),
      county: rnd() < 0.08 ? null : pick(rnd, FILLER_COUNTIES),
      archive,
      reference: rnd() < 0.03 ? null : reference,
      state,
      hasPdf: rnd() < 0.78,
    });
  }

  for (const row of data) {
    row.century =
      row.year !== null && row.year > 0
        ? Math.floor((row.year - 1) / 100) + 1
        : null;
  }

  assertDataset(data, rows, seed);
  return { meta: { schema: SCHEMA, seed, rows: data.length }, rows: data };
}

function assertDataset(data, rows, seed) {
  const fail = (msg) => {
    throw new Error(`fixture invariant violated (seed=${seed}): ${msg}`);
  };

  if (data.length !== rows) fail(`expected ${rows} rows, got ${data.length}`);

  const ids = new Set();
  const refs = new Set();
  const anchorIds = new Set(ANCHORS.map((a) => a.id));
  const anchorSurnames = new Set(ANCHORS.map((a) => a.surname.toLowerCase()));
  const bannedPrefixes = goldenPrefixes().map((p) => p.toLowerCase());

  for (const row of data) {
    if (ids.has(row.id)) fail(`duplicate id ${row.id}`);
    ids.add(row.id);
    if (row.reference !== null) {
      if (refs.has(row.reference)) fail(`duplicate reference ${row.reference}`);
      refs.add(row.reference);
    }
    const lower = row.surname.toLowerCase();
    if (anchorIds.has(row.id)) continue;
    if (anchorSurnames.has(lower)) fail(`filler collides with anchor surname ${row.surname}`);
    for (const p of bannedPrefixes) {
      if (lower.startsWith(p)) {
        fail(`filler surname ${row.surname} starts with golden prefix "${p}"`);
      }
    }
    for (const key of FORBIDDEN_KEYS) {
      if (key in row) fail(`private field ${key} leaked into row ${row.id}`);
    }
  }

  for (const a of ANCHORS) {
    if (!data.some((r) => r.id === a.id)) fail(`anchor ${a.id} missing`);
    if (a.typo && levenshtein(a.typo, a.surname) !== 1) {
      fail(`anchor ${a.surname}: typo "${a.typo}" is not exactly one edit away`);
    }
    if (a.typo && a.typo.length < 4) fail(`typo query "${a.typo}" shorter than 4 chars`);
  }
}

// --- Golden queries ---------------------------------------------------------

export function buildGoldenQueries() {
  const queries = [];
  const push = (q, kind, expect, willId) => {
    queries.push({
      id: `gq-${String(queries.length + 1).padStart(2, "0")}`,
      q,
      kind,
      expect: willId ? { type: expect, willId } : { type: expect },
    });
  };

  // 12 × exact reference → must rank first
  for (const a of ANCHORS) push(a.reference, "exact-reference", "rank1", a.id);
  // 10 × exact full name → must rank first
  for (const a of ANCHORS.slice(0, 10)) {
    push(`${a.firstName} ${a.surname}`, "exact-full-name", "rank1", a.id);
  }
  // 8 × exact surname → must rank first (surname unique across dataset)
  for (const a of ANCHORS.slice(0, 8)) {
    push(a.surname, "exact-surname", "rank1", a.id);
  }
  // 10 × surname prefix → must rank first (prefix unique across dataset)
  for (const a of ANCHORS.slice(0, 10)) {
    const prefix = PREFIX_OVERRIDES[a.surname] ?? a.surname.slice(0, 5);
    push(prefix, "surname-prefix", "rank1", a.id);
  }
  // 10 × one-edit typo → intended record in the top five
  for (const a of ANCHORS.slice(0, 10)) {
    push(a.typo, "one-edit-typo", "top5", a.id);
  }

  if (queries.length !== 50) {
    throw new Error(`expected 50 golden queries, built ${queries.length}`);
  }
  return {
    meta: {
      schema: GOLDEN_SCHEMA,
      seed: SEED,
      datasetRows: DEFAULT_ROWS,
      note: "Exact kinds must return the named record first; one-edit-typo must place it in the top five after stronger exact/prefix matches (verified against a live DB by lane B).",
    },
    queries,
  };
}

// --- CLI --------------------------------------------------------------------

function parseArgs(argv) {
  const args = {
    rows: DEFAULT_ROWS,
    out: resolve(ROOT, ".muse/fixtures/wills-dataset-10k.json"),
    goldens: resolve(ROOT, "tests/fixtures/wills/golden-queries.json"),
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--rows") args.rows = Number(argv[++i]);
    else if (flag === "--out") args.out = resolve(process.cwd(), argv[++i]);
    else if (flag === "--goldens") args.goldens = resolve(process.cwd(), argv[++i]);
    else throw new Error(`unknown flag: ${flag}`);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dataset = generateDataset(args.rows);
  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, `${JSON.stringify(dataset, null, 2)}\n`);
  mkdirSync(dirname(args.goldens), { recursive: true });
  writeFileSync(args.goldens, `${JSON.stringify(buildGoldenQueries(), null, 2)}\n`);
  console.log(
    `dataset: ${dataset.rows.length} rows (seed=${dataset.meta.seed}) → ${args.out}`,
  );
  console.log(`goldens: 50 queries → ${args.goldens}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
