import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Tasks 1.1 + 1.3 verification: sanitized sample fixture conformance, and a
// deterministic seeded 10k dataset + 50 golden queries with rank expectations.
const gen = await import("../../scripts/fixtures/generate-wills-dataset.mjs");

const sample = JSON.parse(
  readFileSync(
    new URL("../fixtures/wills/public-sample.json", import.meta.url),
    "utf8",
  ),
);
const goldens = JSON.parse(
  readFileSync(
    new URL("../fixtures/wills/golden-queries.json", import.meta.url),
    "utf8",
  ),
);

const manifest = sample.manifest;

test("sample rows conform to the approved manifest", () => {
  assert.ok(sample.rows.length > 0);
  for (const row of sample.rows) {
    for (const field of manifest.requiredFields) {
      assert.ok(field in row, `row ${row.id}: missing required ${field}`);
      assert.notEqual(
        row[field],
        null,
        `row ${row.id}: required ${field} is null`,
      );
    }
    for (const key of Object.keys(row)) {
      assert.ok(
        key in manifest.fieldTypes,
        `row ${row.id}: unapproved field ${key}`,
      );
      const nullable = manifest.nullableFields.includes(key);
      if (!nullable) assert.notEqual(row[key], null, `${key} must not be null`);
      if (nullable && row[key] !== null) {
        assert.equal(
          typeof row[key],
          row[key].constructor === Number ? "number" : "string",
        );
      }
    }
    for (const forbidden of manifest.forbiddenFields) {
      assert.ok(
        !(forbidden in row),
        `row ${row.id}: forbidden field ${forbidden}`,
      );
    }
    assert.ok(manifest.publicationStates.includes(row.state));
    assert.equal(typeof row.hasPdf, "boolean");
    // source identifiers present as the source-ID triple
    for (const sid of manifest.sourceIdentifiers) {
      assert.ok(row.sourceId[sid], `row ${row.id}: sourceId.${sid} missing`);
    }
    // century rule
    const expected =
      row.year !== null && row.year > 0
        ? Math.floor((row.year - 1) / 100) + 1
        : null;
    assert.equal(row.century, expected, `row ${row.id}: century mismatch`);
  }
  // fixture covers the states the specs need to prove
  assert.ok(
    sample.rows.some((r) => r.state === "draft"),
    "no draft row to exclude",
  );
  assert.ok(sample.rows.some((r) => r.state === "published"));
  assert.ok(sample.rows.some((r) => r.hasPdf === true));
  assert.ok(sample.rows.some((r) => r.hasPdf === false));
  assert.ok(
    sample.rows.some((r) => r.year === null),
    "no null-year row",
  );
});

test("sample rows contain no private keys anywhere", () => {
  // Scan rows only — the manifest intentionally lists forbidden field names.
  const text = JSON.stringify(sample.rows);
  for (const forbidden of manifest.forbiddenFields) {
    assert.ok(!text.includes(forbidden), `fixture mentions ${forbidden}`);
  }
});

test("dataset generator is deterministic and records its seed", () => {
  const a = JSON.stringify(gen.generateDataset(1000));
  const b = JSON.stringify(gen.generateDataset(1000));
  assert.equal(a, b, "same seed must produce byte-identical output");
  assert.equal(typeof gen.SEED, "string");
  assert.ok(gen.SEED.length > 0);

  const dataset = gen.generateDataset();
  assert.equal(dataset.meta.seed, gen.SEED);
  assert.equal(dataset.rows.length, 10000);
  assert.equal(dataset.meta.schema, "essex-collections.wills.dataset.v1");
});

test("dataset holds unique ids/references, anchors, and no private fields", () => {
  const dataset = gen.generateDataset();
  const ids = new Set();
  const refs = new Set();
  for (const row of dataset.rows) {
    assert.ok(!ids.has(row.id), `duplicate id ${row.id}`);
    ids.add(row.id);
    if (row.reference !== null) {
      assert.ok(
        !refs.has(row.reference),
        `duplicate reference ${row.reference}`,
      );
      refs.add(row.reference);
    }
    for (const forbidden of [
      "r2Key",
      "objectKey",
      "storageKey",
      "pdfUrl",
      "email",
      "token",
      "secret",
    ]) {
      assert.ok(!(forbidden in row), `private field ${forbidden} in dataset`);
    }
    assert.ok(["published", "draft"].includes(row.state));
  }
  for (const anchor of gen.ANCHORS) {
    assert.ok(ids.has(anchor.id), `anchor ${anchor.id} missing from dataset`);
  }
  // representative mix for spec scenarios
  const rows = dataset.rows;
  assert.ok(
    rows.some((r) => r.state === "draft"),
    "no drafts in dataset",
  );
  assert.ok(
    rows.some((r) => r.year === null),
    "no null-year rows",
  );
  assert.ok(
    rows.some((r) => r.hasPdf === false),
    "no hasPdf=false rows",
  );
});

test("golden file matches the generator output (50 queries, expectations recorded)", () => {
  assert.deepEqual(
    goldens,
    gen.buildGoldenQueries(),
    "golden-queries.json drifted from generator; regenerate it",
  );
  const queries = goldens.queries;
  assert.equal(queries.length, 50);
  assert.equal(goldens.meta.seed, gen.SEED);

  const ids = new Set(gen.ANCHORS.map((a) => a.id));
  const kinds = new Map();
  for (const q of queries) {
    assert.ok(
      q.id && q.q && q.kind && q.expect,
      `incomplete golden ${JSON.stringify(q)}`,
    );
    assert.ok(
      q.expect.type === "rank1" || q.expect.type === "top5",
      `${q.id}: unknown expectation ${q.expect.type}`,
    );
    assert.ok(ids.has(q.expect.willId), `${q.id}: willId not an anchor`);
    kinds.set(q.kind, (kinds.get(q.kind) ?? 0) + 1);
  }
  // one-edit typo kind: query is exactly one edit from the anchor surname and >= 4 chars
  for (const q of queries.filter((x) => x.kind === "one-edit-typo")) {
    const anchor = gen.ANCHORS.find((a) => a.id === q.expect.willId);
    assert.ok(q.q.length >= 4, `${q.id}: typo query shorter than 4 chars`);
    assert.equal(
      gen.levenshtein(q.q, anchor.surname),
      1,
      `${q.id}: "${q.q}" is not one edit from ${anchor.surname}`,
    );
    assert.equal(q.expect.type, "top5", `${q.id}: typo must expect top5`);
  }
  // exact kinds must demand rank 1
  for (const q of queries.filter((x) => x.kind !== "one-edit-typo")) {
    assert.equal(
      q.expect.type,
      "rank1",
      `${q.id}: exact kind must expect rank1`,
    );
  }
  assert.equal(kinds.get("one-edit-typo"), 10);
  assert.ok(kinds.get("exact-reference") >= 10);
});
