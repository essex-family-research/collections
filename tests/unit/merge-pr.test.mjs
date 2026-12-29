import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateMergeDecision } from "../../scripts/ci/merge-pr.mjs";
import { classifyChange, GATE_KEYS } from "../../scripts/ci/risk-engine.mjs";
import { GATE_TO_JOB } from "../../scripts/ci/aggregate-quality-gate.mjs";
import { readFileSync } from "node:fs";

const loadFixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../fixtures/diff/${name}.json`, import.meta.url),
      "utf8",
    ),
  );

const MAIN_SHA = "aaaa111bbbb222ccc333ddd444eee555fff666777";

/** Successful CI rollup for the gates a local classification requires. */
function checksFor(local) {
  const checks = [
    { name: "classify", status: "completed", conclusion: "success" },
  ];
  for (const [gate, required] of Object.entries(local.gates)) {
    if (!required) continue;
    const job = GATE_TO_JOB[gate];
    if (job && job !== "quality-gate")
      checks.push({ name: job, status: "completed", conclusion: "success" });
  }
  // non-required jobs still appear (skipped)
  for (const [gate, required] of Object.entries(local.gates)) {
    if (required) continue;
    const job = GATE_TO_JOB[gate];
    if (job && job !== "quality-gate")
      checks.push({ name: job, status: "completed", conclusion: "skipped" });
  }
  checks.push({
    name: "quality-gate",
    status: "completed",
    conclusion: "success",
  });
  return checks;
}

function baseInput(overrides = {}) {
  const local = classifyChange(loadFixture("api-route"));
  return {
    pr: {
      state: "OPEN",
      baseRefName: "main",
      headRefOid: "headsha1234567890",
      mergeable: true,
      mergeStateStatus: "CLEAN",
    },
    checks: checksFor(local),
    local,
    repoSettings: { allowAutoMerge: false, verifiedBranchProtection: true },
    mergeRun: {
      headSha: "mergecandidate0000",
      parents: [MAIN_SHA, "headsha1234567890"],
    },
    currentMainSha: MAIN_SHA,
    ...overrides,
  };
}

test("client-side green checks cannot authorize merge without server protection", () => {
  const decision = evaluateMergeDecision(
    baseInput({
      repoSettings: { allowAutoMerge: false, verifiedBranchProtection: false },
    }),
  );
  assert.equal(decision.ok, false);
  assert.equal(decision.action, "blocked");
  assert.ok(
    decision.reasons.some(
      (reason) => reason.guard === "server-protection-unverified",
    ),
  );
});

test("missing protection evidence fails closed", () => {
  const decision = evaluateMergeDecision(
    baseInput({ repoSettings: { allowAutoMerge: true } }),
  );
  assert.equal(decision.ok, false);
  assert.ok(
    decision.reasons.some(
      (reason) => reason.guard === "server-protection-unverified",
    ),
  );
});

test("verified protection permits the merge decision to evaluate other guards", () => {
  const decision = evaluateMergeDecision(baseInput());
  assert.equal(decision.ok, true, JSON.stringify(decision.reasons));
  assert.equal(decision.action, "merge");
});

test("when the plan allows auto-merge, action is auto-merge", () => {
  const decision = evaluateMergeDecision(
    baseInput({
      repoSettings: { allowAutoMerge: true, verifiedBranchProtection: true },
    }),
  );
  assert.equal(decision.ok, true);
  assert.equal(decision.action, "auto-merge");
});

test("candidate with unrelated head parent is blocked", () => {
  const input = baseInput();
  input.mergeRun.parents[1] = "unrelated-head";
  const decision = evaluateMergeDecision(input);
  assert.equal(decision.ok, false);
  assert.ok(decision.reasons.some((r) => r.guard === "stale-base"));
});

test("closed PR cannot merge", () => {
  const input = baseInput();
  input.pr.state = "CLOSED";
  const decision = evaluateMergeDecision(input);
  assert.equal(decision.ok, false);
  assert.ok(decision.reasons.some((r) => r.guard === "pr-state"));
});

test("non-main base cannot merge", () => {
  const input = baseInput();
  input.pr.baseRefName = "develop";
  const decision = evaluateMergeDecision(input);
  assert.equal(decision.ok, false);
  assert.ok(decision.reasons.some((r) => r.guard === "base-branch"));
});

test("conflicts block merge (Scenario: conflict blocks merge)", () => {
  const input = baseInput();
  input.pr.mergeStateStatus = "DIRTY";
  input.pr.mergeable = false;
  const decision = evaluateMergeDecision(input);
  assert.equal(decision.ok, false);
  assert.ok(decision.reasons.some((r) => r.guard === "conflicts"));
});

test("missing quality-gate check blocks merge", () => {
  const input = baseInput();
  input.checks = input.checks.filter((c) => c.name !== "quality-gate");
  const decision = evaluateMergeDecision(input);
  assert.equal(decision.ok, false);
  assert.ok(decision.reasons.some((r) => r.guard === "quality-gate-missing"));
});

test("quality-gate failure blocks merge (Scenario E)", () => {
  const input = baseInput();
  input.checks = input.checks.map((c) =>
    c.name === "quality-gate" ? { ...c, conclusion: "failure" } : c,
  );
  const decision = evaluateMergeDecision(input);
  assert.equal(decision.ok, false);
  assert.ok(
    decision.reasons.some((r) => r.guard === "quality-gate-not-success"),
  );
});

test("any failed check blocks merge", () => {
  const input = baseInput();
  input.checks = input.checks.map((c) =>
    c.name === "e2e" ? { ...c, conclusion: "failure" } : c,
  );
  const decision = evaluateMergeDecision(input);
  assert.equal(decision.ok, false);
  assert.ok(decision.reasons.some((r) => r.guard === "check-failed"));
});

test("pending checks request waiting, not merging", () => {
  const input = baseInput();
  input.checks = input.checks.map((c) =>
    c.name === "build" ? { ...c, status: "in_progress", conclusion: null } : c,
  );
  const decision = evaluateMergeDecision(input);
  assert.equal(decision.ok, false);
  assert.ok(decision.reasons.some((r) => r.guard === "checks-pending"));
});

test("a required check missing from CI (tampered matrix) blocks merge (Scenario J)", () => {
  const input = baseInput();
  // CI (tampered) never ran security-audit although local High rules require it
  input.checks = input.checks.filter((c) => c.name !== "security-audit");
  const decision = evaluateMergeDecision(input);
  assert.equal(decision.ok, false);
  assert.ok(
    decision.reasons.some(
      (r) =>
        r.guard === "required-check-missing" &&
        r.why.includes("security-audit"),
    ),
  );
});

test("Critical change without independent-qa blocks merge", () => {
  const critical = classifyChange(loadFixture("workflow-edit"));
  const input = baseInput({
    local: critical,
    checks: checksFor(critical).filter((c) => c.name !== "independent-qa"),
  });
  const decision = evaluateMergeDecision(input);
  assert.equal(decision.ok, false);
  assert.ok(
    decision.reasons.some(
      (r) =>
        r.guard === "required-check-missing" ||
        r.guard === "critical-needs-independent-qa",
    ),
  );
});

test("missing local classification blocks merge (independent anchor required)", () => {
  const decision = evaluateMergeDecision(baseInput({ local: null }));
  assert.equal(decision.ok, false);
  assert.ok(decision.reasons.some((r) => r.guard === "local-classification"));
});

test("no CI run for the current merge candidate blocks merge (Scenario L)", () => {
  const decision = evaluateMergeDecision(baseInput({ mergeRun: null }));
  assert.equal(decision.ok, false);
  assert.ok(
    decision.reasons.some((r) => r.guard === "no-ci-for-merge-candidate"),
  );
});

test("stale base (CI ran before main moved) blocks merge (Scenario L)", () => {
  const decision = evaluateMergeDecision(
    baseInput({
      mergeRun: {
        headSha: "oldmerge0000",
        parents: [
          "ffffffffffffffffffffffffffffffffffffffff",
          "headsha1234567890",
        ],
      },
    }),
  );
  assert.equal(decision.ok, false);
  assert.ok(decision.reasons.some((r) => r.guard === "stale-base"));
});

test("unresolvable main tip blocks merge (fail closed)", () => {
  const decision = evaluateMergeDecision(baseInput({ currentMainSha: null }));
  assert.equal(decision.ok, false);
  assert.ok(decision.reasons.some((r) => r.guard === "main-unresolved"));
});

test("no checks at all blocks merge", () => {
  const decision = evaluateMergeDecision(baseInput({ checks: [] }));
  assert.equal(decision.ok, false);
  assert.ok(decision.reasons.some((r) => r.guard === "no-checks"));
});

test("every gate key has a CI job mapping used by the guards", () => {
  for (const key of GATE_KEYS) {
    assert.ok(GATE_TO_JOB[key], `gate ${key} must map to a job`);
  }
});
