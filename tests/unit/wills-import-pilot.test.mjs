import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  fileURLToPath(new URL("../../", import.meta.url)),
);
const script = path.join(repoRoot, "scripts/wills/import-pilot.mjs");
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const EXPECTED_ROWS = 15;
const EXPECTED_DOCS = 41;

function uuid(i) {
  // Deterministic, valid v4-shaped UUIDs for fixtures.
  const hex = i.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

function catalogueFixture(count = EXPECTED_ROWS) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    const year = 1601 + (i % 40);
    rows.push({
      id: uuid(i + 1),
      sourceId: {
        archive: "EX",
        reference: `EX/DP/1603/${100 + i}`,
        sourceRecordId: `EX-1603-${100 + i}`,
      },
      surname: `Surname${i}`,
      firstName: i % 2 === 0 ? `First${i}` : null,
      year,
      century: Math.floor((year - 1) / 100) + 1,
      parish: "St Margaret's",
      occupation: "Weaver",
      county: "Essex",
      archive: "Essex Record Office",
      reference: `EX/DP/1603/${100 + i}`,
      state: "published",
      hasPdf: i % 3 !== 0,
    });
  }
  return { schema: "essex-collections.wills.public-sample.v1", rows };
}

function documentsFixture(count = EXPECTED_DOCS, catalogueCount = EXPECTED_ROWS) {
  const documents = [];
  for (let i = 0; i < count; i++) {
    const isDocx = i === count - 1; // exactly one DOCX, in the held list
    documents.push({
      willId: uuid((i % catalogueCount) + 1),
      r2Key: isDocx
        ? `wills/docx/original-${i}.docx`
        : `wills/pdf/original-${i}.pdf`,
      mime: isDocx ? DOCX_MIME : "application/pdf",
      sizeBytes: 1024 + i,
      sha256: (i % 16).toString(16).repeat(64),
      originalName: isDocx ? `original-${i}.docx` : `original-${i}.pdf`,
      state: isDocx ? "held" : "published",
    });
  }
  return { documents };
}

function run(args, env = {}) {
  // Always start from a clean slate for the dev-branch guards: a test must
  // never inherit (or reach) a real database from the ambient environment.
  const merged = { ...process.env };
  delete merged.WILLS_DEV_DATABASE_URL;
  delete merged.WILLS_DEV_BRANCH_ID;
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete merged[key];
    else merged[key] = value;
  }
  return spawnSync(process.execPath, [script, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env: merged,
  });
}

function withFixtures(mutate, args = [], env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "wills-pilot-"));
  try {
    const catalogue = catalogueFixture();
    const documents = documentsFixture();
    mutate?.({ catalogue, documents });
    const cataloguePath = path.join(dir, "catalogue.json");
    const documentsPath = path.join(dir, "documents.json");
    writeFileSync(cataloguePath, JSON.stringify(catalogue));
    writeFileSync(documentsPath, JSON.stringify(documents));
    return run([cataloguePath, documentsPath, ...args], env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("dry-run (default) validates the 15-row/41-document pilot and exits 0", () => {
  const result = withFixtures();
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout.trim().split("\n").at(-1));
  assert.equal(result.stderr, "");
  assert.equal(report.event, "wills_pilot_validated");
  assert.equal(report.mode, "dry-run");
  assert.equal(report.rows, 15);
  assert.equal(report.documents, 41);
  assert.equal(report.heldDocs, 1);
});

test("dry-run rejects the wrong row count", () => {
  const result = withFixtures(({ catalogue }) => {
    catalogue.rows = catalogue.rows.slice(0, 14);
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /expected 15 catalogue rows, found 14/);
});

test("dry-run rejects the wrong document count", () => {
  const result = withFixtures(({ documents }) => {
    documents.documents = documents.documents.slice(0, 40);
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /expected 41 documents, found 40/);
});

test("dry-run rejects a malformed sha256", () => {
  const result = withFixtures(({ documents }) => {
    documents.documents[0].sha256 = "not-a-sha";
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /sha256 must be 64 lowercase hex/);
});

test("dry-run rejects r2 keys outside the wills/ prefix", () => {
  const result = withFixtures(({ documents }) => {
    documents.documents[0].r2Key = "media/original.pdf";
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /r2Key must be under wills\//);
});

test("dry-run rejects a DOCX original that is not in the held list", () => {
  const result = withFixtures(({ documents }) => {
    const docx = documents.documents.at(-1);
    docx.state = "published";
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /DOCX originals must be in the held list/);
});

test("dry-run rejects a document whose willId is not in the catalogue", () => {
  const result = withFixtures(({ documents }) => {
    documents.documents[0].willId = uuid(999);
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /willId not present in catalogue/);
});

test("dry-run accepts --rows/--docs overrides for non-pilot datasets", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "wills-pilot-"));
  try {
    const catalogue = catalogueFixture(3);
    const documents = documentsFixture(2, 3);
    // the fixture's single DOCX keeps the held rule intact
    const cataloguePath = path.join(dir, "catalogue.json");
    const documentsPath = path.join(dir, "documents.json");
    writeFileSync(cataloguePath, JSON.stringify(catalogue));
    writeFileSync(documentsPath, JSON.stringify(documents));
    const result = run([
      cataloguePath,
      documentsPath,
      "--rows=3",
      "--docs=2",
    ]);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout.trim().split("\n").at(-1));
    assert.equal(report.rows, 3);
    assert.equal(report.documents, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--apply-dev without a non-production dev branch is refused after validation", () => {
  const result = withFixtures(undefined, ["--apply-dev"]);
  // Validation passes (exit would be 1 otherwise); the dev-branch guard exits 2.
  assert.equal(result.status, 2, result.stderr);
  assert.match(
    result.stderr,
    /Apply requires WILLS_DEV_DATABASE_URL and a non-production WILLS_DEV_BRANCH_ID/,
  );
});

test("--apply-dev with a production-looking branch name is refused", () => {
  const result = withFixtures(undefined, ["--apply-dev"], {
    WILLS_DEV_DATABASE_URL: "postgres://dev-branch-only",
    WILLS_DEV_BRANCH_ID: "production",
  });
  assert.equal(result.status, 2, result.stderr);
  assert.match(
    result.stderr,
    /non-production WILLS_DEV_BRANCH_ID/,
  );
});

test("rejects combining --dry-run with --apply-dev and wrong argument counts", () => {
  const both = withFixtures(undefined, ["--dry-run", "--apply-dev"]);
  assert.equal(both.status, 2);
  assert.match(both.stderr, /either --dry-run or --apply-dev/);

  const missing = run([]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Usage: node scripts\/wills\/import-pilot/);
});
