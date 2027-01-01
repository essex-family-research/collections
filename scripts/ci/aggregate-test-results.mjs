#!/usr/bin/env node
/**
 * Test-result aggregator — the single fail-closed decision point for whether
 * a Pull Request is eligible to merge.
 *
 * Inputs:
 *   RISK_MATRIX / --matrix <json> | --matrix-file <path>
 *       The classifier's {schema, riskLevel, gates} document (single
 *       GITHUB_OUTPUT line written by scripts/ci/classify-risk.mjs).
 *   NEEDS_JSON / --needs <json> | --needs-file <path>
 *       toJSON(needs) from the CI workflow: {job: {result, outputs}}.
 *
 * Contract (spec: ci/test-result-aggregation):
 *   - distinguishes Passed / Failed / Not Required / Skipped Unexpectedly /
 *     Cancelled / Timed Out / Blocked;
 *   - a required job that is skipped is a FAILURE, never a pass;
 *   - classifier error, missing/invalid matrix, matrix below the mandatory
 *     floor, or a missing job result => Blocked;
 *   - a not-required job that fails/cancels/times out is still a failure
 *     (fail-closed: it should not have produced a failing result at all);
 *   - exit 0 only when every gate is Passed or Not Required.
 *
 * This module is a pure decision function plus a thin CLI so it can be unit
 * tested exhaustively without GitHub Actions.
 */
import { readFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  GATE_KEYS,
  MANDATORY_GATES,
  validateGates,
  normalizeLevel,
  RANK,
  classifyChange,
} from "./risk-engine.mjs";

export const GATE_TO_JOB = Object.freeze({
  install: "install",
  dependencyIntegrity: "dependency-integrity",
  securityAudit: "security-audit",
  typecheck: "typecheck",
  unitTests: "unit-tests",
  openspecValidation: "openspec-validation",
  build: "build",
  bundleValidation: "cloudflare-bundle",
  e2e: "e2e",
  visualQa: "visual-qa",
  integrationTests: "integration-tests",
  securityReview: "security-review",
    rollbackReadiness: "rollback-readiness",
});

export const STATUS = Object.freeze({
  PASSED: "Passed",
  FAILED: "Failed",
  NOT_REQUIRED: "Not Required",
  SKIPPED_UNEXPECTEDLY: "Skipped Unexpectedly",
  CANCELLED: "Cancelled",
  TIMED_OUT: "Timed Out",
  BLOCKED: "Blocked",
});

// Overall-status precedence: Blocked dominates, then hard failures.
const OVERALL_PRECEDENCE = [
  STATUS.BLOCKED,
  STATUS.FAILED,
  STATUS.CANCELLED,
  STATUS.TIMED_OUT,
  STATUS.SKIPPED_UNEXPECTEDLY,
  STATUS.NOT_REQUIRED,
  STATUS.PASSED,
];

function classifyResult({ required, result }) {
  if (result === undefined || result === null || result === "")
    return STATUS.BLOCKED;
  if (!required) return STATUS.NOT_REQUIRED;
  if (result === "success")
    return STATUS.PASSED;
  if (result === "skipped")
    return STATUS.SKIPPED_UNEXPECTEDLY;
  if (result === "cancelled")
    return STATUS.CANCELLED;
  if (result === "timed_out")
    return STATUS.TIMED_OUT;
  if (result === "failure") return STATUS.FAILED;
  // Unknown result state fails closed.
  return STATUS.BLOCKED;
}

function parseMatrix(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return {
      error: "matrix-missing",
      detail: "no classification matrix available",
    };
  }
  let matrix = raw;
  if (typeof raw === "string") {
    try {
      matrix = JSON.parse(raw);
    } catch (err) {
      return { error: "matrix-unparseable", detail: err.message };
    }
  }
  if (typeof matrix !== "object" || matrix === null) {
    return { error: "matrix-invalid", detail: "matrix is not an object" };
  }
  if (matrix.schema !== "essex-collections.risk.v1") {
    return {
      error: "matrix-invalid-schema",
      detail: `unexpected schema: ${JSON.stringify(matrix.schema)}`,
    };
  }
  const level = normalizeLevel(matrix.riskLevel);
  if (!level) {
    return {
      error: "matrix-invalid-level",
      detail: `unknown riskLevel: ${JSON.stringify(matrix.riskLevel)}`,
    };
  }
  if (typeof matrix.gates !== "object" || matrix.gates === null) {
    return { error: "matrix-missing-gates", detail: "gates object missing" };
  }
  for (const key of GATE_KEYS) {
    if (typeof matrix.gates[key] !== "boolean") {
      return {
        error: "matrix-incomplete",
        detail: `gate ${key} is not a boolean`,
      };
    }
  }
  if (!validateGates(level, matrix.gates)) {
    return {
      error: "matrix-below-floor",
      detail: `gates for ${level} omit mandatory gates: ${MANDATORY_GATES[level].filter((k) => !matrix.gates[k]).join(", ")}`,
    };
  }
  if (!Array.isArray(matrix.diffFiles)) {
    return { error: "matrix-missing-diff", detail: "complete changed-file data is missing" };
  }
  const expected = classifyChange({ files: matrix.diffFiles, aiLevel: matrix.aiLevel });
  const actualGates = JSON.stringify(matrix.gates);
  const expectedGates = JSON.stringify(expected.gates);
  const forcedFull = matrix.allGatesForced === true;
  if (expected.riskLevel !== level || (!forcedFull && actualGates !== expectedGates) ||
      (forcedFull && GATE_KEYS.some((key) => matrix.gates[key] !== true))) {
    return { error: "matrix-does-not-match-diff", detail: "test selection does not match deterministic classification of the complete diff" };
  }
  return { matrix: { ...matrix, riskLevel: level } };
}

/**
 * Pure tests-passed evaluation.
 * @param {{matrix?: object|string|null, needs?: Record<string, {result?: string, outputs?: object}>}} input
 */
export function evaluateTestResults(input = {}) {
  const needs = input.needs;
  const reasons = [];
  const gates = {};

  if (typeof needs !== "object" || needs === null) {
    reasons.push({
      gate: "*",
      status: STATUS.BLOCKED,
      why: "needs context missing",
    });
    for (const key of GATE_KEYS) {
      gates[key] = {
        job: GATE_TO_JOB[key],
        required: null,
        result: null,
        status: STATUS.BLOCKED,
      };
    }
    return finish({
      ok: false,
      status: STATUS.BLOCKED,
      riskLevel: null,
      reasons,
      gates,
    });
  }

  const parsed = parseMatrix(input.matrix);
  const matrixValid = !parsed.error;
  if (!matrixValid) {
    reasons.push({
      gate: "classification",
      status: STATUS.BLOCKED,
      why: `${parsed.error}: ${parsed.detail}`,
    });
  }

  const classifyResultState = needs.classify?.result;
  if (classifyResultState !== "success") {
    reasons.push({
      gate: "classification",
      status: STATUS.BLOCKED,
      why: `classify job did not succeed (result=${classifyResultState ?? "missing"})`,
    });
  }

  const riskLevel = matrixValid ? parsed.matrix.riskLevel : null;

  for (const key of GATE_KEYS) {
    const job = GATE_TO_JOB[key];
    const required = matrixValid ? parsed.matrix.gates[key] : null;
    const entry = needs[job];
    const result = entry?.result;

    let status;
    if (!matrixValid) {
      status = STATUS.BLOCKED;
    } else if (
      entry === undefined ||
      entry === null ||
      result === undefined ||
      result === null ||
      result === ""
    ) {
      status = STATUS.BLOCKED;
      reasons.push({
        gate: key,
        job,
        status,
        why: "required job result missing from needs context",
      });
    } else {
      status = classifyResult({ required, result });
      if (status !== STATUS.PASSED && status !== STATUS.NOT_REQUIRED) {
        reasons.push({
          gate: key,
          job,
          status,
          why: `job ${job} result=${result} while required=${required}`,
        });
      }
    }
    gates[key] = { job, required, result: result ?? null, status };
  }

  let overall = STATUS.PASSED;
  for (const candidate of OVERALL_PRECEDENCE) {
    const hit =
      candidate === STATUS.BLOCKED
        ? reasons.some((r) => r.status === STATUS.BLOCKED) ||
          Object.values(gates).some((g) => g.status === STATUS.BLOCKED)
        : Object.values(gates).some((g) => g.status === candidate);
    if (
      candidate !== STATUS.NOT_REQUIRED &&
      candidate !== STATUS.PASSED &&
      hit
    ) {
      overall = candidate;
      break;
    }
    if (candidate === STATUS.NOT_REQUIRED) {
      // Not Required never dominates an actual failure; handled by order.
      continue;
    }
  }

  const ok = overall === STATUS.PASSED || overall === STATUS.NOT_REQUIRED;
  return finish({
    ok,
    status: ok ? STATUS.PASSED : overall,
    riskLevel,
    reasons,
    gates,
  });
}

function finish({ ok, status, riskLevel, reasons, gates }) {
  return {
    schema: "essex-collections.tests-passed.v1",
    ok,
    status,
    riskLevel,
    reasons,
    gates,
    mandatoryFloors: riskLevel ? MANDATORY_GATES[riskLevel] : null,
    rank: riskLevel ? RANK[riskLevel] : null,
  };
}

function parseArg(argv, name) {
  const i = argv.indexOf(name);
  if (i === -1) return null;
  const value = argv[i + 1];
  if (value === undefined) throw new Error(`${name} requires a value`);
  return value;
}

function printSummary(report) {
  const lines = [];
  lines.push(
    `tests-passed: ${report.status} (riskLevel=${report.riskLevel ?? "unknown"})`,
  );
  for (const [key, gate] of Object.entries(report.gates)) {
    const required =
      gate.required === null ? "?" : gate.required ? "required" : "optional";
    lines.push(
      `  [${gate.status}] ${key} (job=${gate.job}, ${required}, result=${gate.result ?? "missing"})`,
    );
  }
  for (const reason of report.reasons) {
    lines.push(`  reason: ${reason.gate}: ${reason.why}`);
  }
  console.log(lines.join("\n"));

  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    const rows = Object.entries(report.gates)
      .map(
        ([key, g]) =>
          `| ${key} | ${g.job} | ${g.required ? "required" : "optional"} | ${g.result ?? "missing"} | ${g.status} |`,
      )
      .join("\n");
    const md = [
      `## tests-passed: ${report.status}`,
      "",
      `Risk level: **${report.riskLevel ?? "unknown"}**`,
      "",
      "| Gate | Job | Required | Result | Status |",
      "|---|---|---|---|---|",
      rows,
      "",
      ...(report.reasons.length
        ? [
            "### Reasons",
            ...report.reasons.map((r) => `- \`${r.gate}\`: ${r.why}`),
          ]
        : []),
      "",
    ].join("\n");
    appendFileSync(summaryFile, md);
  }
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      "aggregate-tests-passed.mjs --matrix <json|file via --matrix-file> --needs <json via --needs-file>",
    );
    console.log("env fallbacks: RISK_MATRIX, NEEDS_JSON");
    process.exit(0);
  }

  try {
    const matrixFile = parseArg(argv, "--matrix-file");
    const needsFile = parseArg(argv, "--needs-file");
    const matrixArg = parseArg(argv, "--matrix");
    const needsArg = parseArg(argv, "--needs");

    const matrixRaw = matrixFile
      ? readFileSync(matrixFile, "utf8")
      : (matrixArg ?? process.env.RISK_MATRIX ?? null);
    const needsRaw = needsFile
      ? readFileSync(needsFile, "utf8")
      : (needsArg ?? process.env.NEEDS_JSON ?? null);

    let needs = null;
    if (needsRaw !== null && needsRaw !== "") {
      needs = typeof needsRaw === "string" ? JSON.parse(needsRaw) : needsRaw;
    }

    const report = evaluateTestResults({ matrix: matrixRaw, needs });
    printSummary(report);
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  } catch (err) {
    // Any aggregator error must block merge (fail closed).
    console.error(`aggregate-tests-passed: error: ${err.message}`);
    console.log(
      JSON.stringify(
        {
          schema: "essex-collections.tests-passed.v1",
          ok: false,
          status: STATUS.BLOCKED,
          reasons: [
            { gate: "aggregator", status: STATUS.BLOCKED, why: err.message },
          ],
        },
        null,
        2,
      ),
    );
    process.exit(1);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
