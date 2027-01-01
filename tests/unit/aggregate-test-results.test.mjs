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
// the env entry `WILLS_DEV_DATABASE_URL: ${{ secrets.WILLS_DEV_DATABASE_URL }}`
// in the integration-tests job's job-level env block. EVERY other occurrence
// of the `secrets` context token is forbidden, regardless of syntax:
//   secrets.NAME (dot), secrets['NAME'] (index), toJSON(secrets),
//   bare `secrets`, in any casing, in env values or run: blocks alike.
// Rationale: a dot-syntax-only regex can be bypassed with index access or by
// passing the whole secrets context around. The guard therefore flags any
// word-boundary `secrets` token (case-insensitive) in ci.yml text except that
// single exact approved line. The guard scans ci.yml text only — the fixture
// strings below live in this test file, not in ci.yml. Current ci.yml contains
// no other `secrets` word (no comments etc.), so no further scoping is needed;
// if a legitimate mention is ever added, tighten ALLOWED_SECRET_ENV_LINE
// handling rather than relaxing the token rule. Production credentials stay
// absolutely forbidden.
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

/**
 * Tolerant job-boundary line: ANY 2-space-indented `key:` line under
 * `jobs:` starts a new job slice. The match deliberately stops at the
 * colon so trailing whitespace, a trailing `# comment`, and any other
 * same-line suffix are tolerated, and quoted keys ('name': / "name":)
 * are accepted with quotes stripped from the parsed name. A strict
 * `key:$` regex misses decorated headers such as `  leak_job: # sneaky`,
 * which swallows the following job into the previous slice and would
 * wrongly count an approved-form env line inside it as THE approved
 * occurrence. Valid GitHub job IDs: letters, digits, underscore,
 * hyphen; must start with a letter or underscore. No `g` flag, so
 * exec()ing it per line carries no lastIndex state.
 */
const JOB_HEADER_RE =
  /^ {2}('([A-Za-z_][A-Za-z0-9_-]*)'|"([A-Za-z_][A-Za-z0-9_-]*)"|([A-Za-z_][A-Za-z0-9_-]*)):/;
const jobHeaderName = (m) => m[2] ?? m[3] ?? m[4];

/** Job slices of the `jobs:` section: [{ name, start, end }] (0-based lines). */
function jobSlices(lines) {
  // Tolerate the same decorations on the `jobs:` section anchor itself;
  // if it is ever unrecognized the guard fails closed (no slices => no
  // approved line => violation), never open.
  const jobsStart = lines.findIndex((l) => /^jobs:/.test(l));
  if (jobsStart === -1) return [];
  const headers = [];
  for (let i = jobsStart + 1; i < lines.length; i++) {
    const m = JOB_HEADER_RE.exec(lines[i]);
    if (m) headers.push({ name: jobHeaderName(m), line: i });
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
  // Flag ANY occurrence of the `secrets` context token — word-boundary,
  // case-insensitive — covering secrets.NAME, secrets['NAME'],
  // toJSON(secrets), and bare `secrets`, anywhere in the text. The only
  // exception is a match sitting on the exact approved env line inside the
  // approved job's job-level env block (allowedLines).
  const tokenChar = /[A-Za-z0-9_$.'"\[\](){}-]/;
  const snippetAt = (index) => {
    let start = index;
    let end = index;
    while (start > 0 && tokenChar.test(text[start - 1])) start--;
    while (end < text.length && tokenChar.test(text[end])) end++;
    return text.slice(start, end);
  };
  for (const m of text.matchAll(/\bsecrets\b/gi)) {
    const lineIdx = lineOf(m.index);
    if (allowedLines.has(lineIdx)) {
      allowedCount += 1;
      continue;
    }
    const inRun = runRanges.some(([s, e]) => lineIdx >= s && lineIdx <= e);
    const isApprovedRef = text.startsWith(ALLOWED_SECRET_REF, m.index);
    if (inRun) {
      violations.push(
        `line ${lineIdx + 1}: secrets context must never appear in a ` +
          `run: block (${snippetAt(m.index)})`,
      );
      continue;
    }
    if (isApprovedRef) {
      const owning = jobs.find((j) => lineIdx >= j.start && lineIdx <= j.end);
      violations.push(
        `line ${lineIdx + 1}: ${ALLOWED_SECRET_REF} is allowed only as the ` +
          `WILLS_DEV_DATABASE_URL env value in the ${ALLOWED_SECRET_JOB} job` +
          (owning ? ` (found in job: ${owning.name})` : " (found outside any job)"),
      );
      continue;
    }
    violations.push(
      `line ${lineIdx + 1}: forbidden reference ${snippetAt(m.index)}`,
    );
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

test("guard rejects index-syntax secrets access inside a run: block", () => {
  const indexForm = [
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
    "      - name: Index access bypass",
    "        run: echo ${{ secrets['OTHER_SECRET'] }}",
    "",
  ].join("\n");
  const violations = findSecretViolations(indexForm);
  assert.ok(violations.length > 0, "secrets['...'] index form must fail");
  assert.ok(
    violations.some((v) => v.includes("secrets['OTHER_SECRET']")),
    violations.join("\n"),
  );
});

test("guard rejects toJSON(secrets) inside a run: block", () => {
  const toJSONForm = [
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
    "      - name: Whole-context leak",
    "        run: echo ${{ toJSON(secrets) }}",
    "",
  ].join("\n");
  const violations = findSecretViolations(toJSONForm);
  assert.ok(violations.length > 0, "toJSON(secrets) must fail");
  assert.ok(
    violations.some((v) => v.includes("toJSON(secrets)")),
    violations.join("\n"),
  );
});

test("guard rejects a bare secrets reference in another job env", () => {
  const bareSecrets = [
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
    "      LEAK: ${{ secrets }}",
    "    steps:",
    "      - name: Build",
    "        run: npm run build",
    "",
  ].join("\n");
  const violations = findSecretViolations(bareSecrets);
  assert.ok(violations.length > 0, "bare secrets context must fail");
  assert.ok(
    violations.some((v) => v.includes("forbidden reference secrets")),
    violations.join("\n"),
  );
});

test("guard rejects a duplicate approved env line", () => {
  const duplicate = [
    "name: CI",
    "",
    "on: pull_request",
    "",
    "jobs:",
    "  integration-tests:",
    "    runs-on: ubuntu-latest",
    "    env:",
    "      WILLS_DEV_DATABASE_URL: ${{ secrets.WILLS_DEV_DATABASE_URL }}",
    "      WILLS_DEV_DATABASE_URL: ${{ secrets.WILLS_DEV_DATABASE_URL }}",
    "    steps:",
    "      - name: Integration tests",
    "        run: npm run test:integration",
    "",
  ].join("\n");
  const violations = findSecretViolations(duplicate);
  assert.ok(violations.length > 0, "duplicate approved env line must fail");
  assert.ok(
    violations.some((v) => v.includes("found 2")),
    violations.join("\n"),
  );
});

test("guard rejects the approved env line in a job with a mixed-case/underscore ID", () => {
  // jobSlices must recognize valid GitHub job IDs beyond lowercase-hyphen
  // (letters, digits, underscore, hyphen; leading letter or underscore),
  // otherwise the misplaced line would be mis-attributed to a later job's
  // slice and wrongly counted as approved.
  const otherJobId = [
    "name: CI",
    "",
    "on: pull_request",
    "",
    "jobs:",
    "  Other_Job:",
    "    runs-on: ubuntu-latest",
    "    env:",
    "      WILLS_DEV_DATABASE_URL: ${{ secrets.WILLS_DEV_DATABASE_URL }}",
    "    steps:",
    "      - name: Integration tests",
    "        run: npm run test:integration",
    "  integration-tests:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - name: Integration tests",
    "        run: npm run test:integration",
    "",
  ].join("\n");
  const violations = findSecretViolations(otherJobId);
  assert.ok(
    violations.length > 0,
    "approved env line moved into Other_Job must fail",
  );
  assert.ok(
    violations.some((v) => v.includes("found in job: Other_Job")),
    violations.join("\n"),
  );
  assert.ok(
    violations.some((v) => v.includes("found 0")),
    violations.join("\n"),
  );
});

// ---------------------------------------------------------------------------
// Job-boundary tolerance (re-QA, 2027-01-01): a decorated job header
// declared AFTER integration-tests must still split the slice, so the
// approved-form env line inside it never counts as THE approved occurrence.
// Each fixture's ONLY approved-form env line sits in the second job — the
// strict `key:$` regex swallowed that job into the integration-tests slice
// and wrongly accepted the line (allowedCount === 1, zero violations).
// ---------------------------------------------------------------------------

/**
 * Workflow whose only approved-form env line sits inside a second job
 * declared after integration-tests, using the given (possibly decorated)
 * job header line. The guard must reject it: that line may count only
 * inside the real integration-tests job slice.
 */
function workflowWithLeakJobHeader(headerLine) {
  return [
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
    headerLine,
    "    runs-on: ubuntu-latest",
    "    env:",
    "      WILLS_DEV_DATABASE_URL: ${{ secrets.WILLS_DEV_DATABASE_URL }}",
    "    steps:",
    "      - name: Leak",
    "        run: npm test",
    "",
  ].join("\n");
}

function assertLeakJobRejected(text, jobName, label) {
  const violations = findSecretViolations(text);
  assert.ok(violations.length > 0, `${label}: leak job must fail the guard`);
  assert.ok(
    violations.some((v) => v.includes(`found in job: ${jobName}`)),
    `${label}: ${violations.join("\n")}`,
  );
  assert.ok(
    violations.some((v) => v.includes("found 0")),
    `${label}: ${violations.join("\n")}`,
  );
}

test("guard rejects the approved env line in a job header with a trailing comment", () => {
  assertLeakJobRejected(
    workflowWithLeakJobHeader("  leak_job: # sneaky"),
    "leak_job",
    "job header with trailing comment",
  );
});

test("guard rejects the approved env line under a job header with trailing spaces", () => {
  assertLeakJobRejected(
    workflowWithLeakJobHeader("  leak_spaced:   "),
    "leak_spaced",
    "job header with trailing whitespace",
  );
});

test("guard rejects the approved env line under a quoted job header", () => {
  assertLeakJobRejected(
    workflowWithLeakJobHeader("  'leak_quoted':"),
    "leak_quoted",
    "single-quoted job header",
  );
  assertLeakJobRejected(
    workflowWithLeakJobHeader('  "leak_quoted":'),
    "leak_quoted",
    "double-quoted job header",
  );
});

test("gate jobs run only under classifier control", () => {
  // Same tolerant job-boundary logic as jobSlices()/JOB_HEADER_RE — any
  // 2-space-indented `key:` line, trailing whitespace / `# comment` and
  // quoted keys honored — but scanned over the raw workflow text with the
  // character offset of the preceding newline, which the slices below use.
  const headers = [];
  let offset = 0;
  for (const line of workflow.split("\n")) {
    const m = JOB_HEADER_RE.exec(line);
    if (m) headers.push({ name: jobHeaderName(m), index: offset - 1 });
    offset += line.length + 1;
  }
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
