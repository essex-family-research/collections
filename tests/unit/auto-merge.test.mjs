import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TRUSTED_AUTHORS,
  TRUSTED_QA_REVIEWERS,
  DELIVERY_POLICY_PATTERNS,
  isDeliveryPolicyPath,
  headMovedSinceSuite,
  MAX_CHANGED_FILES,
  isTrustedAuthor,
  pickLatestCheckRun,
  deriveQaRequired,
  evaluateAutoMerge,
} from "../../scripts/ci/auto-merge.mjs";

const REPO = "essex-family-research/collections";
const HEAD = "abc1234def5678900000000000000000000000000";
const OTHER_SHA = "0000000000000000000000000000000000000000";
const AUTHOR = "Keepgoing-30";
const REVIEWER = "michael-ai-agent[bot]"; // trusted QA reviewer, ≠ author
const RANDOM_APPROVER = "random-public-approver";

/** Harmless non-policy paths used as the default changed-file evidence. */
const DOCS_FILES = ["docs/ci/overview.md", "src/pages/index.astro"];

function pr(overrides = {}) {
  return {
    number: 1,
    state: "open",
    draft: false,
    base: { ref: "main" },
    head: { sha: HEAD, repo: { full_name: REPO } },
    user: { login: AUTHOR },
    mergeable_state: "clean",
    ...overrides,
  };
}

function check(
  name,
  {
    id = 1,
    conclusion = "success",
    status = "completed",
    app = { slug: "github-actions", id: 15368 },
    head_sha = HEAD,
  } = {},
) {
  return { id, name, status, conclusion, app, head_sha };
}

function greenChecks() {
  return [check("quality-gate", { id: 10 })];
}

function qaChecks(conclusion = "success") {
  return [check("quality-gate", { id: 10 }), check("independent-qa", { id: 11, conclusion })];
}

function approval({ commit_id = HEAD, state = "APPROVED", user = REVIEWER } = {}) {
  return { state, commit_id, user: { login: user } };
}

function guards(result) {
  return result.reasons.map((r) => r.guard);
}

test("all-green trusted same-repo PR merges", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr(),
    checkRuns: greenChecks(),
    reviews: null,
  });
  assert.equal(decision.ok, true);
  assert.equal(decision.action, "merge");
  assert.deepEqual(decision.reasons, []);
});

test("trusted authors are matched case-insensitively", () => {
  assert.equal(isTrustedAuthor("keepgoing-30"), true);
  assert.equal(isTrustedAuthor("MICHAEL-AI-AGENT[BOT]"), true);
  assert.equal(isTrustedAuthor("someone-else"), false);
  assert.ok(TRUSTED_AUTHORS.includes("michael-ai-agent[bot]"));
});

test("external fork PR never auto-merges", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr({ head: { sha: HEAD, repo: { full_name: "attacker/collections" } } }),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("external-fork"));
});

test("fork with deleted head repo is treated as external (fail closed)", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr({ head: { sha: HEAD, repo: null } }),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("external-fork"));
});

test("untrusted author is blocked", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr({ user: { login: "random-developer" } }),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("untrusted-author"));
});

test("red quality-gate blocks auto-merge", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr(),
    checkRuns: [check("quality-gate", { id: 10, conclusion: "failure" })],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("quality-gate-failed"));
});

test("pending quality-gate blocks auto-merge", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr(),
    checkRuns: [check("quality-gate", { id: 10, status: "in_progress", conclusion: null })],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("quality-gate-pending"));
});

test("quality-gate from an untrusted app is rejected", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr(),
    checkRuns: [
      check("quality-gate", { id: 10, app: { slug: "someone-elses-app", id: 99999 } }),
    ],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("quality-gate-untrusted"));
});

test("latest quality-gate run wins over an older failed rerun base", () => {
  const runs = [
    check("quality-gate", { id: 9, conclusion: "failure" }),
    check("quality-gate", { id: 11, conclusion: "success" }),
  ];
  assert.equal(pickLatestCheckRun(runs, "quality-gate", HEAD).id, 11);
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr(),
    checkRuns: runs,
  });
  assert.equal(decision.ok, true);
});

test("quality-gate recorded for a different SHA does not count", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr(),
    checkRuns: [check("quality-gate", { id: 10, head_sha: OTHER_SHA })],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("quality-gate-missing"));
});

test("stale QA approval (different SHA) blocks auto-merge", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(),
    checkRuns: qaChecks("success"),
    reviews: [approval({ commit_id: OTHER_SHA })],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-approval-missing"));
  assert.match(decision.reasons[0].why, /stale approval/);
});

test("dismissed approval blocks auto-merge", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(),
    checkRuns: qaChecks("success"),
    reviews: [
      approval(),
      { state: "DISMISSED", commit_id: HEAD, user: { login: REVIEWER } },
    ],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-approval-missing"));
  assert.match(decision.reasons[0].why, /dismissed/);
});

test("changes-requested after approval revokes QA", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(),
    checkRuns: qaChecks("success"),
    reviews: [
      approval(),
      { state: "CHANGES_REQUESTED", commit_id: HEAD, user: { login: REVIEWER } },
    ],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-approval-missing"));
});

test("self-approval by the author does not satisfy QA", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(),
    checkRuns: qaChecks("success"),
    reviews: [approval({ user: AUTHOR })],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-approval-missing"));
});

test("required QA with a fresh independent approval merges", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(),
    checkRuns: qaChecks("success"),
    reviews: [approval()],
  });
  assert.equal(decision.ok, true);
  assert.equal(decision.action, "merge");
});

test("required QA without review evidence fails closed", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(),
    checkRuns: qaChecks("success"),
    reviews: null,
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-reviews-unavailable"));
});

test("failing independent-qa check blocks even when not flagged required", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: false,
    pr: pr(),
    checkRuns: qaChecks("failure"),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("independent-qa-not-success"));
});

test("absent independent-qa check is OK only when QA was not required", () => {
  assert.equal(deriveQaRequired(greenChecks()), false);
  assert.equal(deriveQaRequired(qaChecks("success")), true);
  assert.equal(deriveQaRequired(qaChecks("skipped")), false);
  const notRequired = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: false,
    pr: pr(),
    checkRuns: greenChecks(),
  });
  assert.equal(notRequired.ok, true);
  const requiredMissing = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(),
    checkRuns: greenChecks(),
    reviews: [],
  });
  assert.equal(requiredMissing.ok, false);
  assert.ok(guards(requiredMissing).includes("independent-qa-missing"));
});

test("draft PR is blocked", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr({ draft: true }),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("draft"));
});

test("non-main base is blocked", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr({ base: { ref: "release" } }),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("base-not-main"));
});

test("closed PR and non-clean mergeable states are skipped", () => {
  const closed = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr({ state: "closed" }),
    checkRuns: greenChecks(),
  });
  assert.equal(closed.ok, false);
  assert.ok(guards(closed).includes("pr-not-open"));

  for (const state of ["dirty", "blocked", "behind", "unknown", "unstable"]) {
    const decision = evaluateAutoMerge({
      repository: REPO,
      headSha: HEAD,
      pr: pr({ mergeable_state: state }),
      checkRuns: greenChecks(),
    });
    assert.equal(decision.ok, false, `mergeable_state=${state} must block`);
    assert.ok(guards(decision).includes("mergeable-state"));
  }
});

test("moved head SHA (checks read for older commit) blocks", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: OTHER_SHA,
    changedFiles: DOCS_FILES,
    pr: pr({ head: { sha: HEAD, repo: { full_name: REPO } } }),
    checkRuns: [check("quality-gate", { id: 10, head_sha: OTHER_SHA })],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("head-moved"));
});

// --- Delivery-policy block -------------------------------------------------

test("delivery-policy patterns cover every Critical pipeline path", () => {
  for (const p of [
    ".github/workflows/ci.yml",
    ".github/ci/policy-manifest.json",
    "scripts/ci/auto-merge.mjs",
    "scripts/ci/rollback.mjs",
    "openspec/config.yaml",
    "cloudflare.config.ts",
    "astro.config.mjs",
    "astro.config.ts",
  ]) {
    assert.equal(isDeliveryPolicyPath(p), true, `${p} must be delivery-policy`);
  }
  for (const p of [
    "docs/ci/overview.md",
    "src/pages/index.astro",
    "openspec/changes/example/proposal.md",
    "package.json",
    "",
    null,
  ]) {
    assert.equal(isDeliveryPolicyPath(p), false, `${String(p)} must be allowed`);
  }
  assert.ok(DELIVERY_POLICY_PATTERNS.length >= 5);
});

test("PR touching a workflow file is blocked even when all checks are green", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: [".github/workflows/ci.yml"],
    pr: pr(),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("delivery-policy"));
  assert.match(decision.reasons[0].why, /workflow/);
});

test("PR touching scripts/ci is blocked", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: ["docs/ci/overview.md", "scripts/ci/risk-engine.mjs"],
    pr: pr(),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("delivery-policy"));
});

test("normal docs/src PR is allowed", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr(),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, true);
  assert.deepEqual(decision.reasons, []);
});

test("missing changed-file evidence fails closed", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    pr: pr(),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("files-unavailable"));
});

// --- QA reviewer allowlist --------------------------------------------------

test("trusted QA reviewer allowlist is exported", () => {
  assert.ok(TRUSTED_QA_REVIEWERS.includes("michael-ai-agent[bot]"));
  assert.ok(TRUSTED_QA_REVIEWERS.includes("Keepgoing-30"));
  assert.equal(TRUSTED_QA_REVIEWERS.length, 2);
});

test("random public approver is blocked even when checks are green", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(),
    checkRuns: qaChecks("success"),
    reviews: [approval({ user: RANDOM_APPROVER })],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-approval-missing"));
  assert.match(decision.reasons[0].why, /TRUSTED_QA_REVIEWERS/);
});

test("bot approving Keepgoing-30's PR satisfies QA", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(), // author Keepgoing-30
    checkRuns: qaChecks("success"),
    reviews: [approval({ user: "michael-ai-agent[bot]" })],
  });
  assert.equal(decision.ok, true);
});

test("Keepgoing-30 approving the bot's PR satisfies QA", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr({ user: { login: "michael-ai-agent[bot]" } }),
    checkRuns: qaChecks("success"),
    reviews: [approval({ user: "Keepgoing-30" })],
  });
  assert.equal(decision.ok, true);
});

test("bot self-approval without the QA-Session line is blocked", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr({ user: { login: "michael-ai-agent[bot]" } }),
    checkRuns: qaChecks("success"),
    reviews: [approval({ user: "michael-ai-agent[bot]" })],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-approval-missing"));
});

test("bot self-approval with `- QA-Session: independent` satisfies the interim exception", () => {
  const body = [
    "## Summary",
    "",
    "## Independent QA",
    "- Reviewer: michael-ai-agent[bot]",
    "- Verdict: PASS",
    `- Commit: ${HEAD}`,
    "- QA-Session: independent",
    "- Findings: none",
    "",
  ].join("\n");
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr({ user: { login: "michael-ai-agent[bot]" }, body }),
    checkRuns: qaChecks("success"),
    reviews: [approval({ user: "michael-ai-agent[bot]" })],
  });
  assert.equal(decision.ok, true);
});

test("human author cannot use the bot's self-approval exception", () => {
  const body = [
    "## Independent QA",
    "- Reviewer: Keepgoing-30",
    "- QA-Session: independent",
    "",
  ].join("\n");
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr({ body }), // author Keepgoing-30 self-approves
    checkRuns: qaChecks("success"),
    reviews: [approval({ user: "Keepgoing-30" })],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-approval-missing"));
});

// --- Freshness helpers ------------------------------------------------------

test("headMovedSinceSuite detects a head that moved since the payload", () => {
  assert.equal(headMovedSinceSuite(HEAD, HEAD.toUpperCase()), false);
  assert.equal(headMovedSinceSuite(null, HEAD), false);
  assert.equal(headMovedSinceSuite(HEAD, null), false);
  assert.equal(headMovedSinceSuite(OTHER_SHA, HEAD), true);
});

test("mergeable=null (GitHub still computing) blocks", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr({ mergeable: null }),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("mergeable-pending"));
});

test("file evidence limit constant is 300", () => {
  assert.equal(MAX_CHANGED_FILES, 300);
});
