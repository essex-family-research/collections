import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  evaluateTestResults,
  GATE_TO_JOB,
  STATUS,
} from "../../scripts/ci/aggregate-test-results.mjs";
import {
  GATE_KEYS,
  classifyChange,
  gatesFor,
  MANDATORY_GATES,
} from "../../scripts/ci/risk-engine.mjs";

const repoRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cli = path.join(repoRoot, "scripts", "ci", "aggregate-test-results.mjs");

const loadFixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../fixtures/diff/${name}.json`, import.meta.url),
      "utf8",
    ),
  );

test("CI passes classification through an artifact file and compact job results", () => {
  const workflow = readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8");
  assert.match(workflow, /name: Download classification artifact/);
  assert.match(workflow, /RISK_MATRIX_FILE: classification\/risk\.json/);
  assert.match(workflow, /--matrix-file \"\$RISK_MATRIX_FILE\"/);
  assert.doesNotMatch(workflow, /toJSON\(needs\)/);
});

/** Build a compact matrix exactly like classify-risk.mjs writes it. */
function matrixFor(fixtureName) {
  const result = classifyChange(loadFixture(fixtureName));
  return JSON.stringify({
    schema: result.schema,
    riskLevel: result.riskLevel,
    deterministicLevel: result.deterministicLevel,
    gates: result.gates,
    scopes: result.scopes,
    diffFiles: result.diffFiles,
    fullCiSuite: result.fullCiSuite,
    allGatesForced: result.allGatesForced,
  });
}

/** Simulate the needs context: classify success + every gate job result. */
function needsFor(matrix, overrides = {}) {
  const gates = JSON.parse(matrix).gates;
  const needs = { classify: { result: "success", outputs: {} } };
  for (const key of GATE_KEYS) {
    const job = GATE_TO_JOB[key];
    needs[job] = { result: gates[key] ? "success" : "skipped" };
  }
  return { ...needs, ...overrides };
}

// ---------------------------------------------------------------------------
// All-success scenarios per risk level (Scenario F)
// ---------------------------------------------------------------------------

test("Low risk change with legit skips passes tests-passed", () => {
  const matrix = matrixFor("css-only");
  const report = evaluateTestResults({ matrix, needs: needsFor(matrix) });
  assert.equal(report.ok, true);
  assert.equal(report.status, STATUS.PASSED);
  assert.equal(report.riskLevel, "low");
  // non-required jobs are Not Required, not silently "passed"
  assert.equal(report.gates.securityAudit.status, STATUS.NOT_REQUIRED);
  assert.equal(report.gates.install.status, STATUS.NOT_REQUIRED);
});

test("Medium risk change passes when targeted gates succeed", () => {
  const matrix = matrixFor("component-logic");
  const report = evaluateTestResults({ matrix, needs: needsFor(matrix) });
  assert.equal(report.ok, true);
  assert.equal(report.gates.unitTests.status, STATUS.PASSED);
  assert.equal(report.gates.securityAudit.status, STATUS.NOT_REQUIRED);
});

test("High risk change requires security gates without a review job", () => {
  const matrix = matrixFor("api-route");
  const report = evaluateTestResults({ matrix, needs: needsFor(matrix) });
  assert.equal(report.ok, true);
  assert.equal(report.gates.independentQa, undefined);
  assert.equal(report.gates.securityAudit.required, false);
  assert.equal(report.gates.integrationTests.required, true);
  assert.equal(report.gates.rollbackReadiness.required, false);
  assert.equal(report.gates.rollbackReadiness.status, STATUS.NOT_REQUIRED);
});

test("Critical change passes when all required jobs succeed", () => {
  const matrix = matrixFor("workflow-edit");
  const report = evaluateTestResults({ matrix, needs: needsFor(matrix) });
  assert.equal(report.ok, true);
  for (const key of GATE_KEYS)
    assert.ok([STATUS.PASSED, STATUS.NOT_REQUIRED].includes(report.gates[key].status), key);
});

// ---------------------------------------------------------------------------
// Failure states (Scenarios E, I, J, K)
// ---------------------------------------------------------------------------

test("required job failure => Failed (Scenario E: CI failure blocks merge)", () => {
  const matrix = matrixFor("css-only");
  const report = evaluateTestResults({
    matrix,
    needs: needsFor(matrix, { build: { result: "failure" } }),
  });
  assert.equal(report.ok, false);
  assert.equal(report.status, STATUS.FAILED);
  assert.equal(report.gates.build.status, STATUS.FAILED);
});

test("required job skipped unexpectedly => Skipped Unexpectedly fails (Scenario I)", () => {
  const matrix = matrixFor("css-only");
  const report = evaluateTestResults({
    matrix,
    needs: needsFor(matrix, { "visual-qa": { result: "skipped" } }),
  });
  assert.equal(report.ok, false);
  assert.equal(report.status, STATUS.SKIPPED_UNEXPECTEDLY);
  assert.equal(report.gates.visualQa.status, STATUS.SKIPPED_UNEXPECTEDLY);
});

test("required job cancelled => Cancelled fails", () => {
  const matrix = matrixFor("css-only");
  const report = evaluateTestResults({
    matrix,
    needs: needsFor(matrix, { build: { result: "cancelled" } }),
  });
  assert.equal(report.ok, false);
  assert.equal(report.status, STATUS.CANCELLED);
});

test("required job timed out => Timed Out fails", () => {
  const matrix = matrixFor("css-only");
  const report = evaluateTestResults({
    matrix,
    needs: needsFor(matrix, { build: { result: "timed_out" } }),
  });
  assert.equal(report.ok, false);
  assert.equal(report.status, STATUS.TIMED_OUT);
});

test("not-required job failure does not block the gate", () => {
  const matrix = matrixFor("css-only");
  const report = evaluateTestResults({
    matrix,
    needs: needsFor(matrix, { "security-audit": { result: "failure" } }),
  });
  assert.equal(report.ok, true);
  assert.equal(report.gates.securityAudit.status, STATUS.NOT_REQUIRED);
});

test("missing job result => Blocked", () => {
  const matrix = matrixFor("css-only");
  const needs = needsFor(matrix);
  delete needs["unit-tests"];
  const report = evaluateTestResults({ matrix, needs });
  assert.equal(report.ok, false);
  assert.equal(report.gates.unitTests.status, STATUS.BLOCKED);
});

// ---------------------------------------------------------------------------
// Classifier / matrix failure => Blocked (Scenario J/K, fail closed)
// ---------------------------------------------------------------------------

test("missing matrix (classifier failure) => Blocked (Scenario K)", () => {
  const report = evaluateTestResults({
    matrix: null,
    needs: { classify: { result: "failure" } },
  });
  assert.equal(report.ok, false);
  assert.equal(report.status, STATUS.BLOCKED);
  assert.ok(
    report.reasons.some(
      (r) => r.why.includes("matrix-missing") || r.why.includes("classify"),
    ),
  );
});

test("unparseable matrix => Blocked", () => {
  const report = evaluateTestResults({ matrix: "{not json", needs: {} });
  assert.equal(report.ok, false);
  assert.equal(report.status, STATUS.BLOCKED);
});

test("tampered test selection is blocked", () => {
  const matrix = matrixFor("css-only");
  const tampered = JSON.parse(matrix);
  tampered.gates.visualQa = false; // removes the affected presentation check
  const report = evaluateTestResults({
    matrix: JSON.stringify(tampered),
    needs: needsFor(matrix),
  });
  assert.equal(report.ok, false);
  assert.equal(report.status, STATUS.BLOCKED);
  assert.ok(report.reasons.some((r) => r.why.includes("matrix-does-not-match-diff")));
});

test("foreign schema => Blocked", () => {
  const report = evaluateTestResults({
    matrix: JSON.stringify({ schema: "evil.v9", riskLevel: "low", gates: {} }),
    needs: {},
  });
  assert.equal(report.ok, false);
  assert.equal(report.status, STATUS.BLOCKED);
});

test("classify job not successful => Blocked even when all jobs pass", () => {
  const matrix = matrixFor("css-only");
  const needs = needsFor(matrix, { classify: { result: "failure" } });
  const report = evaluateTestResults({ matrix, needs });
  assert.equal(report.ok, false);
  assert.equal(report.status, STATUS.BLOCKED);
});

test("missing needs context => Blocked", () => {
  const report = evaluateTestResults({
    matrix: matrixFor("css-only"),
    needs: undefined,
  });
  assert.equal(report.ok, false);
  assert.equal(report.status, STATUS.BLOCKED);
});

// ---------------------------------------------------------------------------
// CLI behavior (exit codes are the merge decision)
// ---------------------------------------------------------------------------

test("CLI exits 0 for an all-green simulation and 1 for a failure", () => {
  const matrix = matrixFor("css-only");
  const green = needsFor(matrix);
  const okRun = spawnSync(
    process.execPath,
    [cli, "--matrix", matrix, "--needs", JSON.stringify(green)],
    {
      encoding: "utf8",
      cwd: repoRoot,
    },
  );
  assert.equal(okRun.status, 0, okRun.stdout + okRun.stderr);

  const failing = needsFor(matrix, { build: { result: "failure" } });
  const failRun = spawnSync(
    process.execPath,
    [cli, "--matrix", matrix, "--needs", JSON.stringify(failing)],
    {
      encoding: "utf8",
      cwd: repoRoot,
    },
  );
  assert.notEqual(failRun.status, 0);
  assert.match(failRun.stdout, /"status": "Failed"/);
});

test("CLI exits non-zero when inputs are missing (fail closed)", () => {
  const run = spawnSync(process.execPath, [cli], {
    encoding: "utf8",
    cwd: repoRoot,
    env: { ...process.env, RISK_MATRIX: "", NEEDS_JSON: "" },
  });
  assert.notEqual(run.status, 0);
});

// ---------------------------------------------------------------------------
// Static contract of the workflow itself (task 4.4)
// ---------------------------------------------------------------------------

const workflow = readFileSync(
  path.join(repoRoot, ".github", "workflows", "ci.yml"),
  "utf8",
);

test("workflow has no path filters (required checks must always be created)", () => {
  // `paths:`/`paths-ignore:` under on: would skip the whole workflow for
  // some PRs, so required checks would never appear. Assert they are absent
  // in the trigger section (the first `jobs:` boundary).
  const triggerSection = workflow.slice(0, workflow.indexOf("\njobs:"));
  assert.ok(
    !/paths(-ignore)?:/.test(triggerSection),
    "no path filters allowed in workflow triggers",
  );
  assert.match(triggerSection, /pull_request:/);
});

test("workflow tests-passed job always runs and depends on every gate job", () => {
  const qualityGate = workflow.slice(workflow.indexOf("  tests-passed:"));
  assert.match(qualityGate, /if: always\(\)/);
  for (const job of Object.values(GATE_TO_JOB)) {
    assert.ok(
      qualityGate.includes(`- ${job}`),
      `tests-passed must need job ${job}`,
    );
  }
  assert.ok(qualityGate.includes("- classify"));
});

test("workflow pins actions to immutable commit SHAs and uses minimal permissions", () => {
  assert.match(workflow, /permissions:\n  contents: read/);
  const uses = [...workflow.matchAll(/uses:\s*([^\s]+)@([^\s]+)/g)];
  assert.ok(uses.length > 0);
  for (const [, action, ref] of uses) {
    assert.match(
      ref,
      /^[0-9a-f]{40}$/,
      `${action} must be pinned to a 40-char SHA, got ${ref}`,
    );
  }
});

test("workflow forbids pull_request_target and continue-on-error", () => {
  assert.ok(
    !workflow.includes("pull_request_target"),
    "pull_request_target must never run untrusted PR code",
  );
  assert.ok(
    !workflow.includes("continue-on-error"),
    "continue-on-error must not mask required gate failures",
  );
});

// ---------------------------------------------------------------------------
// Secret-reference guard (Michael's approval, 2027-01-01):
// exactly ONE secret reference is allowed anywhere in ci.yml —
// `secrets.WILLS_DEV_DATABASE_URL` as the env value of WILLS_DEV_DATABASE_URL
// in the integration-tests job's job-level env block. Every other
// `secrets.<NAME>` reference is forbidden, and the allowed reference must
// never appear inside a run: block. Production credentials stay forbidden.
// ---------------------------------------------------------------------------

const ALLOWED_SECRET_REF = "secrets.WILLS_DEV_DATABASE_URL";
const ALLOWED_SECRET_JOB = "integration-tests";
const ALLOWED_SECRET_ENV_LINE =
  /^ {6}WILLS_DEV_DATABASE_URL: \$\{\{ secrets\.WILLS_DEV_DATABASE_URL \}\}$/;

/** Line ranges (0-based, inclusive) covered by every run: block. */
function runBlockRanges(lines) {
  const ranges = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:-\s+)?run:(.*)$/.exec(lines[i]);
    if (!m) continue;
    const indent = m[1].length;
    const inline = m[2].trim();
    // Single-line `run: ...` vs block scalar (`run: >`, `run: |`, `run:`).
    if (inline !== "" && !/^[>|][+-]?$/.test(inline)) {
      ranges.push([i, i]);
      continue;
    }
    let j = i + 1;
    while (j < lines.length) {
      const line = lines[j];
      if (line.trim() === "" || line.search(/\S/) > indent) j++;
      else break;
    }
    ranges.push([i, j - 1]);
  }
  return ranges;
}

/** Job slices of the `jobs:` section: [{ name, start, end }] (0-based lines). */
function jobSlices(lines) {
  const jobsStart = lines.findIndex((l) => l === "jobs:");
  if (jobsStart === -1) return [];
  const headers = [];
  for (let i = jobsStart + 1; i < lines.length; i++) {
    const m = /^ {2}([a-z][a-z0-9-]*):$/.exec(lines[i]);
    if (m) headers.push({ name: m[1], line: i });
  }
  return headers.map((h, i) => ({
    name: h.name,
    start: h.line,
    end: i + 1 < headers.length ? headers[i + 1].line - 1 : lines.length - 1,
  }));
}

/**
 * Analyze workflow text and return a list of violation strings (empty = ok).
 * Pure and deterministic so negative tests can run it on mutated copies.
 */
function findSecretViolations(text) {
  const violations = [];
  const lines = text.split("\n");

  // Production credentials remain absolutely forbidden, anywhere.
  if (/CLOUDFLARE_API_TOKEN/.test(text)) {
    violations.push("production credential CLOUDFLARE_API_TOKEN is forbidden");
  }

  const lineStarts = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }
  const lineOf = (index) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (lineStarts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  const runRanges = runBlockRanges(lines);
  const jobs = jobSlices(lines);

  // Line indexes where the allowed env value sits in the allowed job's
  // job-level env block (between `    env:` and the next 4-space key,
  // which is `    steps:`).
  const allowedLines = new Set();
  for (const job of jobs) {
    if (job.name !== ALLOWED_SECRET_JOB) continue;
    let inJobEnv = false;
    for (let i = job.start + 1; i <= job.end; i++) {
      const line = lines[i];
      if (/^ {4}env:$/.test(line)) {
        inJobEnv = true;
        continue;
      }
      if (inJobEnv && /^ {4}\S/.test(line)) inJobEnv = false;
      if (inJobEnv && ALLOWED_SECRET_ENV_LINE.test(line)) allowedLines.add(i);
    }
  }

  let allowedCount = 0;
  for (const m of text.matchAll(/secrets\.[A-Za-z0-9_]*/g)) {
    const lineIdx = lineOf(m.index);
    if (m[0] === ALLOWED_SECRET_REF && allowedLines.has(lineIdx)) {
      allowedCount += 1;
      continue;
    }
    if (m[0] === ALLOWED_SECRET_REF) {
      if (runRanges.some(([s, e]) => lineIdx >= s && lineIdx <= e)) {
        violations.push(
          `line ${lineIdx + 1}: ${ALLOWED_SECRET_REF} must never appear in a run: block`,
        );
        continue;
      }
      const owning = jobs.find((j) => lineIdx >= j.start && lineIdx <= j.end);
      violations.push(
        `line ${lineIdx + 1}: ${ALLOWED_SECRET_REF} is allowed only as the ` +
          `WILLS_DEV_DATABASE_URL env value in the ${ALLOWED_SECRET_JOB} job` +
          (owning ? ` (found in job: ${owning.name})` : " (found outside any job)"),
      );
      continue;
    }
    violations.push(`line ${lineIdx + 1}: forbidden reference ${m[0]}`);
  }

  if (allowedCount !== 1) {
    violations.push(
      `expected exactly one ${ALLOWED_SECRET_REF} env reference, found ${allowedCount}`,
    );
  }
  return violations;
}

test("workflow never deploys or holds production credentials", () => {
  assert.ok(!/wrangler\s+deploy/.test(workflow), "no wrangler deploy step");
  assert.ok(!/cf deploy --prebuilt --tag/.test(workflow), "no cf deploy step");
  assert.ok(!/CLOUDFLARE_API_TOKEN/.test(workflow), "no production API token");
  const violations = findSecretViolations(workflow);
  assert.deepEqual(violations, [], violations.join("\n"));
});

test("guard rejects a different secret name in the allowed env slot", () => {
  const mutated = workflow.replace(
    "secrets.WILLS_DEV_DATABASE_URL",
    "secrets.OTHER_DATABASE_URL",
  );
  assert.notEqual(mutated, workflow, "mutation must change the workflow");
  const violations = findSecretViolations(mutated);
  assert.ok(violations.length > 0, "different secret name must fail");
  assert.ok(
    violations.some((v) => v.includes("secrets.OTHER_DATABASE_URL")),
    violations.join("\n"),
  );
});

test("guard rejects the allowed secret name in a different job", () => {
  const otherJob = [
    "name: CI",
    "",
    "on: pull_request",
    "",
    "jobs:",
    "  integration-tests:",
    "    runs-on: ubuntu-latest",
    "    env:",
    "      WILLS_DEV_DATABASE_URL: ${{ secrets.WILLS_DEV_DATABASE_URL }}",
    "    steps:",
    "      - name: Integration tests",
    "        run: npm run test:integration",
    "  build:",
    "    runs-on: ubuntu-latest",
    "    env:",
    "      WILLS_DEV_DATABASE_URL: ${{ secrets.WILLS_DEV_DATABASE_URL }}",
    "    steps:",
    "      - name: Build",
    "        run: npm run build",
    "",
  ].join("\n");
  const violations = findSecretViolations(otherJob);
  assert.ok(violations.length > 0, "allowed secret in another job must fail");
  assert.ok(
    violations.some((v) => v.includes("found in job: build")),
    violations.join("\n"),
  );
});

test("guard rejects the allowed secret name inside a run: block", () => {
  const inRunBlock = [
    "name: CI",
    "",
    "on: pull_request",
    "",
    "jobs:",
    "  integration-tests:",
    "    runs-on: ubuntu-latest",
    "    env:",
    "      WILLS_DEV_DATABASE_URL: ${{ secrets.WILLS_DEV_DATABASE_URL }}",
    "    steps:",
    "      - name: Leaky inline run",
    "        run: echo ${{ secrets.WILLS_DEV_DATABASE_URL }}",
    "",
  ].join("\n");
  const violations = findSecretViolations(inRunBlock);
  assert.ok(violations.length > 0, "allowed secret in a run: block must fail");
  assert.ok(
    violations.some((v) => v.includes("must never appear in a run: block")),
    violations.join("\n"),
  );

  const inBlockScalar = [
    "name: CI",
    "",
    "on: pull_request",
    "",
    "jobs:",
    "  integration-tests:",
    "    runs-on: ubuntu-latest",
    "    env:",
    "      WILLS_DEV_DATABASE_URL: ${{ secrets.WILLS_DEV_DATABASE_URL }}",
    "    steps:",
    "      - name: Leaky block scalar run",
    "        run: >",
    "          echo ${ secrets.WILLS_DEV_DATABASE_URL }",
    "",
  ].join("\n");
  const blockViolations = findSecretViolations(inBlockScalar);
  assert.ok(
    blockViolations.some((v) => v.includes("must never appear in a run: block")),
    blockViolations.join("\n"),
  );
});

test("guard rejects any other secrets. reference", () => {
  const topLevelEnv = [
    "name: CI",
    "",
    "on: pull_request",
    "",
    "env:",
    "  SOMETHING: ${{ secrets.SOMETHING_ELSE }}",
    "",
    "jobs:",
    "  integration-tests:",
    "    runs-on: ubuntu-latest",
    "    env:",
    "      WILLS_DEV_DATABASE_URL: ${{ secrets.WILLS_DEV_DATABASE_URL }}",
    "    steps:",
    "      - name: Integration tests",
    "        run: npm run test:integration",
    "",
  ].join("\n");
  const violations = findSecretViolations(topLevelEnv);
  assert.ok(violations.length > 0, "any other secrets. reference must fail");
  assert.ok(
    violations.some((v) => v.includes("forbidden reference secrets.SOMETHING_ELSE")),
    violations.join("\n"),
  );

  // Zero references also fails: the one approved reference must be present.
  const noneAtAll = [
    "name: CI",
    "",
    "on: pull_request",
    "",
    "jobs:",
    "  integration-tests:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - name: Integration tests",
    "        run: npm run test:integration",
    "",
  ].join("\n");
  const noneViolations = findSecretViolations(noneAtAll);
  assert.ok(
    noneViolations.some((v) => v.includes("found 0")),
    noneViolations.join("\n"),
  );
});

test("gate jobs run only under classifier control", () => {
  const headerRe = /\n {2}([a-z][a-z0-9-]*):\n/g;
  const headers = [...workflow.matchAll(headerRe)].map((m) => ({
    name: m[1],
    index: m.index,
  }));
  const sliceFor = (name) => {
    const i = headers.findIndex((h) => h.name === name);
    assert.ok(i !== -1, `job ${name} missing`);
    const start = headers[i].index;
    const end = i + 1 < headers.length ? headers[i + 1].index : workflow.length;
    return workflow.slice(start, end);
  };
  for (const [gate, job] of Object.entries(GATE_TO_JOB)) {
    const slice = sliceFor(job);
    assert.match(slice, /needs: \[classify/, `${job} must depend on classify`);
    assert.ok(
      slice.includes(`needs.classify.outputs.gate_${gate} == 'true'`),
      `${job} must be gated by its classifier output gate_${gate}`,
    );
  }
  const qualityGate = sliceFor("tests-passed");
  assert.match(
    qualityGate,
    /if: always\(\)/,
    "tests-passed must run even when jobs are skipped",
  );
  for (const job of Object.values(GATE_TO_JOB)) {
    assert.ok(
      qualityGate.includes(`- ${job}`),
      `tests-passed must need job ${job}`,
    );
  }
  assert.ok(qualityGate.includes("- classify"));
});

test("mandatory floors align with the workflow job list", () => {
  for (const level of Object.keys(MANDATORY_GATES)) {
    for (const gate of MANDATORY_GATES[level]) {
      assert.ok(GATE_TO_JOB[gate], `floor gate ${gate} has a job mapping`);
    }
  }
  assert.equal(Object.keys(GATE_TO_JOB).length, GATE_KEYS.length);
  const gates = gatesFor("critical", {});
  assert.equal(gates.openspecValidation, false);
  assert.equal(Object.entries(gates).filter(([key]) => key !== "openspecValidation").every(([, value]) => value === true), true);
});
