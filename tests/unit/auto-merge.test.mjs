import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  TRUSTED_AUTHORS,
  TRUSTED_QA_REVIEWERS,
  DELIVERY_POLICY_PATTERNS,
  isDeliveryPolicyPath,
  headMovedSinceTrigger,
  MAX_CHANGED_FILES,
  isTrustedAuthor,
  pickLatestCheckRun,
  deriveQaRequired,
  evaluateAutoMerge,
  evaluateWorkflowRunTrigger,
  workflowRunIdFromDetailsUrl,
  squashCommitMessage,
  candidatePrNumbers,
  CI_WORKFLOW_PATH,
  TRIGGERING_RUN_EVENTS,
  fetchPullRequestFiles,
  gatherEvidence,
  dispatchProductionVerify,
  main,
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
    mergeable: true,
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

function approval({
  commit_id = HEAD,
  state = "APPROVED",
  user = REVIEWER,
  ...rest // id, submitted_at, … pass through for ordering-sensitive fixtures
} = {}) {
  return { state, commit_id, user: { login: user }, ...rest };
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

// --- Cross-reviewer revocation + defensive ordering (round-4) ----------------

test("CHANGES_REQUESTED from ANY other reviewer blocks auto-merge despite a trusted approval", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(),
    checkRuns: qaChecks("success"),
    reviews: [
      // Trusted reviewer approved the exact head…
      approval({ id: 1, submitted_at: "2026-12-28T10:00:00Z" }),
      // …but ANY other reviewer's latest decisive review requests changes.
      {
        id: 2,
        submitted_at: "2026-12-28T11:00:00Z",
        state: "CHANGES_REQUESTED",
        commit_id: HEAD,
        user: { login: "another-reviewer" },
      },
    ],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-changes-requested"));
  const reason = decision.reasons.find((r) => r.guard === "qa-changes-requested");
  assert.match(reason.why, /any reviewer/);
});

test("CHANGES_REQUESTED by an UNTRUSTED reviewer still blocks (any user)", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(),
    checkRuns: qaChecks("success"),
    reviews: [
      approval({ id: 1, submitted_at: "2026-12-28T10:00:00Z" }),
      {
        id: 2,
        submitted_at: "2026-12-28T11:00:00Z",
        state: "CHANGES_REQUESTED",
        commit_id: HEAD,
        user: { login: RANDOM_APPROVER },
      },
    ],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-changes-requested"));
});

test("dismissal of the approval blocks even when listed BEFORE the approval", () => {
  // Reverse-chronological array: the dismissal (id 2, later submitted_at)
  // comes first — sorting must still make it the approver's latest review.
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(),
    checkRuns: qaChecks("success"),
    reviews: [
      {
        id: 2,
        submitted_at: "2026-12-28T11:00:00Z",
        state: "DISMISSED",
        commit_id: HEAD,
        user: { login: REVIEWER },
      },
      approval({ id: 1, submitted_at: "2026-12-28T10:00:00Z" }),
    ],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-approval-missing"));
  assert.match(decision.reasons[0].why, /dismissed/);
});

test("a chronologically-latest approval wins regardless of array order", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(),
    checkRuns: qaChecks("success"),
    reviews: [
      // Approval listed first but chronologically newest…
      approval({ id: 2, submitted_at: "2026-12-28T12:00:00Z" }),
      // …older changes-requested by the same reviewer listed second.
      approval({
        id: 1,
        submitted_at: "2026-12-28T11:00:00Z",
        state: "CHANGES_REQUESTED",
      }),
    ],
  });
  assert.equal(decision.ok, true);
  assert.deepEqual(decision.reasons, []);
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
    "cloudflare.config.js",
    "cloudflare.config.mjs",
    "astro.config.mjs",
    "astro.config.ts",
    "wrangler.toml",
    "wrangler.json",
    "wrangler.jsonc",
    "wrangler-staging.toml",
    // wrangler configs match in ANY directory, not just the repo root
    // (round-4 finding: nested deploy config must still block auto-merge):
    "config/wrangler.toml",
    "deploy/nested/wrangler.jsonc",
    "apps/web/wrangler-staging.toml",
    "a/b/c/wrangler.json5",
    "./config/wrangler.toml",
  ]) {
    assert.equal(isDeliveryPolicyPath(p), true, `${p} must be delivery-policy`);
  }
  for (const p of [
    "docs/ci/overview.md",
    "src/pages/index.astro",
    "openspec/changes/example/proposal.md",
    "package.json",
    "docs/wrangler-notes.md", // wrong extension
    "src/mywrangler.toml", // basename must START with "wrangler"
    "",
    null,
  ]) {
    assert.equal(isDeliveryPolicyPath(p), false, `${String(p)} must be allowed`);
  }
  assert.ok(DELIVERY_POLICY_PATTERNS.length >= 6);
});

test("PR touching a NESTED wrangler config is blocked even when all checks are green", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: ["docs/notes.md", "config/deploy/wrangler.toml"],
    pr: pr(),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("delivery-policy"));
  assert.match(decision.reasons[0].why, /wrangler/);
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
  assert.ok(TRUSTED_QA_REVIEWERS.includes("michael-ai-qa[bot]"));
  assert.equal(TRUSTED_QA_REVIEWERS.length, 3);
});

test("michael-ai-qa[bot] approval on the exact head SHA satisfies QA", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr(), // author Keepgoing-30
    checkRuns: qaChecks("success"),
    reviews: [approval({ user: "michael-ai-qa[bot]" })],
  });
  assert.equal(decision.ok, true);
  assert.deepEqual(decision.reasons, []);
});

test("michael-ai-qa[bot] self-approval of its own PR is blocked", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    qaRequired: true,
    pr: pr({ user: { login: "michael-ai-qa[bot]" } }),
    checkRuns: qaChecks("success"),
    reviews: [approval({ user: "michael-ai-qa[bot]" })],
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-approval-missing"));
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

test("bot self-approval is blocked (interim exception removed)", () => {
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

test("a `- QA-Session: independent` line does not unlock self-approval (exception removed)", () => {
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
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("qa-approval-missing"));
});

test("human self-approval is blocked (no exception exists)", () => {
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

test("headMovedSinceTrigger detects a head that moved since the payload", () => {
  assert.equal(headMovedSinceTrigger(HEAD, HEAD.toUpperCase()), false);
  assert.equal(headMovedSinceTrigger(null, HEAD), false);
  assert.equal(headMovedSinceTrigger(HEAD, null), false);
  assert.equal(headMovedSinceTrigger(OTHER_SHA, HEAD), true);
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

test("absent/undefined mergeable blocks (only mergeable=true may merge)", () => {
  const base = pr();
  delete base.mergeable; // absent → undefined
  const absent = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: base,
    checkRuns: greenChecks(),
  });
  assert.equal(absent.ok, false);
  assert.ok(guards(absent).includes("mergeable-not-true"));
  assert.match(absent.reasons[0].why, /absent/);

  const undefinedDecision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr({ mergeable: undefined }),
    checkRuns: greenChecks(),
  });
  assert.equal(undefinedDecision.ok, false);
  assert.ok(guards(undefinedDecision).includes("mergeable-not-true"));
});

test("mergeable=false blocks even with mergeable_state=clean", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr({ mergeable: false }),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("mergeable-not-true"));
});

test("file evidence limit constant is 300", () => {
  assert.equal(MAX_CHANGED_FILES, 300);
});

// --- CLI evidence: fetchPullRequestFiles ------------------------------------

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

test("fetchPullRequestFiles paginates all pages and includes previous_filename", async () => {
  const urls = [];
  const page1 = Array.from({ length: 100 }, (_, i) => ({
    filename: `docs/page1-${i}.md`,
  }));
  page1[0] = { filename: "docs/new.md", previous_filename: "docs/old.md" };
  const page2 = [
    { filename: "docs/page2-0.md" },
    {
      filename: "docs/ci-workflow-backup.md",
      previous_filename: ".github/workflows/ci.yml",
    },
  ];
  const fetchImpl = async (url) => {
    urls.push(url);
    const page = Number(new URL(url).searchParams.get("page"));
    return jsonResponse(page === 1 ? page1 : page2);
  };
  const files = await fetchPullRequestFiles(REPO, 1, "token", fetchImpl);
  assert.equal(urls.length, 2, "both pages must be fetched");
  assert.match(urls[0], /per_page=100&page=1/);
  assert.match(urls[1], /per_page=100&page=2/);
  // 100 entries + old path of the page-1 rename, then 2 entries + old path.
  assert.equal(files.length, 104);
  assert.ok(files.includes("docs/old.md"));
  // The rename-away policy path is visible to the delivery-policy guard…
  assert.ok(files.includes(".github/workflows/ci.yml"));
  assert.equal(isDeliveryPolicyPath(".github/workflows/ci.yml"), true);
  // …while the new docs path alone would never trip it.
  assert.equal(isDeliveryPolicyPath("docs/ci-workflow-backup.md"), false);
});

test("renaming a delivery-policy file away still blocks auto-merge", async () => {
  const fetchImpl = async () =>
    jsonResponse([
      {
        filename: "docs/ci-workflow-backup.md",
        previous_filename: ".github/workflows/ci.yml",
      },
    ]);
  const changedFiles = await fetchPullRequestFiles(REPO, 1, "token", fetchImpl);
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles,
    pr: pr(),
    checkRuns: greenChecks(),
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("delivery-policy"));
});

test("fetchPullRequestFiles fails closed past the 300-file evidence limit", async () => {
  const fullPage = () =>
    Array.from({ length: 100 }, (_, i) => ({ filename: `docs/f-${i}.md` }));
  // 4 full pages = 400 entries > 300 — the cap must throw, never truncate.
  const fetchImpl = async () => jsonResponse(fullPage());
  await assert.rejects(
    () => fetchPullRequestFiles(REPO, 1, "token", fetchImpl),
    /over the 300-file evidence limit/,
  );
});

test("fetchPullRequestFiles fails closed on non-array payloads and HTTP errors", async () => {
  await assert.rejects(
    () =>
      fetchPullRequestFiles(REPO, 1, "token", async () =>
        jsonResponse({ unexpected: true }),
      ),
    /non-array/,
  );
  await assert.rejects(
    () =>
      fetchPullRequestFiles(REPO, 1, "token", async () =>
        jsonResponse({}, 500),
      ),
    /HTTP 500/,
  );
  await assert.rejects(
    () =>
      fetchPullRequestFiles(REPO, 1, "token", async () => {
        throw new Error("network down");
      }),
    /network down/,
  );
});

// --- CLI evidence: gatherEvidence -------------------------------------------

const PR_URL = `https://api.github.com/repos/${REPO}/pulls/1`;

test("gatherEvidence fails closed when the head moved since the workflow_run payload", async () => {
  const fetchImpl = async (url) => {
    if (url === PR_URL) {
      return jsonResponse({
        number: 1,
        head: { sha: HEAD, repo: { full_name: REPO } },
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  const evidence = await gatherEvidence({
    repo: REPO,
    token: "token",
    number: 1,
    triggerHeadSha: OTHER_SHA,
    fetchImpl,
  });
  assert.equal(evidence.error?.guard, "head-moved-since-trigger");
  assert.match(evidence.error.why, /stale/);
  assert.equal(evidence.headSha, HEAD);
});

test("gatherEvidence fails closed when the changed-file fetch fails", async () => {
  const fetchImpl = async (url) => {
    if (url === PR_URL) {
      return jsonResponse({
        number: 1,
        head: { sha: HEAD, repo: { full_name: REPO } },
      });
    }
    if (url.includes("/check-runs")) {
      return jsonResponse({
        total_count: 1,
        check_runs: [check("quality-gate", { id: 10 })],
      });
    }
    if (url.includes("/pulls/1/files")) return jsonResponse({}, 500);
    throw new Error(`unexpected fetch: ${url}`);
  };
  const evidence = await gatherEvidence({
    repo: REPO,
    token: "token",
    number: 1,
    triggerHeadSha: HEAD,
    fetchImpl,
  });
  assert.equal(evidence.error?.guard, "delivery-policy-unverified");
  assert.match(evidence.error.why, /HTTP 500/);
});

test("gatherEvidence propagates a hard network failure (caller fails closed)", async () => {
  const fetchImpl = async () => {
    throw new Error("network down");
  };
  await assert.rejects(
    () =>
      gatherEvidence({
        repo: REPO,
        token: "token",
        number: 1,
        triggerHeadSha: HEAD,
        fetchImpl,
      }),
    /network down/,
  );
});

test("gatherEvidence reads ALL review pages when QA is required", async () => {
  const urls = [];
  const page1 = Array.from({ length: 100 }, (_, i) => ({
    id: i,
    state: "COMMENTED",
    user: { login: `reviewer-${i}` },
    commit_id: HEAD,
  }));
  const page2 = [
    {
      id: 100,
      state: "APPROVED",
      user: { login: REVIEWER },
      commit_id: HEAD,
    },
  ];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url === PR_URL) {
      return jsonResponse({
        number: 1,
        head: { sha: HEAD, repo: { full_name: REPO } },
      });
    }
    if (url.includes("/check-runs")) {
      return jsonResponse({
        total_count: 2,
        check_runs: [
          check("quality-gate", { id: 10 }),
          check("independent-qa", { id: 11, conclusion: "success" }),
        ],
      });
    }
    if (url.includes("/pulls/1/files")) {
      return jsonResponse([{ filename: "docs/x.md" }]);
    }
    if (url.includes("/pulls/1/reviews")) {
      const page = Number(new URL(url).searchParams.get("page"));
      return jsonResponse(page === 1 ? page1 : page2);
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  const evidence = await gatherEvidence({
    repo: REPO,
    token: "token",
    number: 1,
    triggerHeadSha: HEAD,
    fetchImpl,
  });
  assert.equal(evidence.error, undefined);
  assert.equal(evidence.qaRequired, true);
  assert.equal(evidence.reviews.length, 101, "page-2 approval must be visible");
  assert.equal(
    urls.filter((u) => u.includes("/reviews")).length,
    2,
    "both review pages must be fetched",
  );
});

test("gatherEvidence skips the reviews fetch when QA was not required", async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url === PR_URL) {
      return jsonResponse({
        number: 1,
        head: { sha: HEAD, repo: { full_name: REPO } },
      });
    }
    if (url.includes("/check-runs")) {
      return jsonResponse({
        total_count: 1,
        check_runs: [check("quality-gate", { id: 10 })],
      });
    }
    if (url.includes("/pulls/1/files")) {
      return jsonResponse([{ filename: "docs/x.md" }]);
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  const evidence = await gatherEvidence({
    repo: REPO,
    token: "token",
    number: 1,
    triggerHeadSha: HEAD,
    fetchImpl,
  });
  assert.equal(evidence.error, undefined);
  assert.equal(evidence.qaRequired, false);
  assert.equal(evidence.reviews, null);
  assert.equal(urls.filter((u) => u.includes("/reviews")).length, 0);
});

// --- Production-verify dispatch payload --------------------------------------

test("dispatchProductionVerify POSTs {ref: main, inputs: {commit}}", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({
      url,
      method: options.method ?? "GET",
      body: options.body,
    });
    return { ok: true, status: 201, text: async () => "" };
  };
  await dispatchProductionVerify(REPO, "token", HEAD, fetchImpl);
  assert.equal(calls.length, 1);
  assert.match(
    calls[0].url,
    /\/actions\/workflows\/production-verify\.yml\/dispatches$/,
  );
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(JSON.parse(calls[0].body), {
    ref: "main",
    inputs: { commit: HEAD },
  });
});

// --- workflow_run trigger validation (round-5 security redesign) -------------

const RUN_REPO_ID = 424242;

/** A well-formed workflow_run event payload; override workflow_run fields. */
function runPayload(runOverrides = {}, topOverrides = {}) {
  return {
    repository: { id: RUN_REPO_ID, full_name: REPO },
    workflow_run: {
      conclusion: "success",
      event: "pull_request",
      path: CI_WORKFLOW_PATH,
      head_sha: HEAD,
      head_repository: { id: RUN_REPO_ID, full_name: REPO },
      pull_requests: [{ number: 1 }],
      ...runOverrides,
    },
    ...topOverrides,
  };
}

test("valid workflow_run payload passes trigger validation", () => {
  const result = evaluateWorkflowRunTrigger(runPayload());
  assert.equal(result.ok, true);
  assert.deepEqual(result.reasons, []);
  assert.equal(result.headSha, HEAD);
  assert.ok(TRIGGERING_RUN_EVENTS.includes("pull_request"));
  assert.ok(TRIGGERING_RUN_EVENTS.includes("pull_request_review"));
  assert.equal(CI_WORKFLOW_PATH, ".github/workflows/ci.yml");
});

test("workflow_run from a FORK head repository is blocked", () => {
  const result = evaluateWorkflowRunTrigger(
    runPayload({
      head_repository: { id: 999999, full_name: "attacker/collections" },
    }),
  );
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((r) => r.guard === "workflow-run-fork"));
});

test("workflow_run with a missing head_repository or repository id fails closed", () => {
  const noHead = evaluateWorkflowRunTrigger(runPayload({ head_repository: null }));
  assert.equal(noHead.ok, false);
  assert.ok(noHead.reasons.some((r) => r.guard === "workflow-run-repo-ids"));

  const noRepo = evaluateWorkflowRunTrigger(runPayload({}, { repository: {} }));
  assert.equal(noRepo.ok, false);
  assert.ok(noRepo.reasons.some((r) => r.guard === "workflow-run-repo-ids"));
});

test("wrong event, wrong path, or non-success conclusion blocks trigger validation", () => {
  for (const [overrides, guard] of [
    [{ event: "workflow_dispatch" }, "workflow-run-event"],
    [{ event: "push" }, "workflow-run-event"],
    [{ event: undefined }, "workflow-run-event"],
    [{ path: ".github/workflows/nightly.yml" }, "workflow-run-path"],
    [{ path: undefined }, "workflow-run-path"],
    [{ conclusion: "failure" }, "workflow-run-conclusion"],
    [{ conclusion: null }, "workflow-run-conclusion"],
    [{ conclusion: "skipped" }, "workflow-run-conclusion"],
  ]) {
    const result = evaluateWorkflowRunTrigger(runPayload(overrides));
    assert.equal(result.ok, false, `must block: ${JSON.stringify(overrides)}`);
    assert.ok(
      result.reasons.some((r) => r.guard === guard),
      `guard ${guard} expected for ${JSON.stringify(overrides)}`,
    );
  }
});

test("missing or malformed workflow_run payload fails closed", () => {
  for (const payload of [null, {}, { workflow_run: null }, { workflow_run: "nope" }]) {
    const result = evaluateWorkflowRunTrigger(payload);
    assert.equal(result.ok, false, JSON.stringify(payload));
    assert.ok(result.reasons.some((r) => r.guard === "workflow-run-missing"));
  }
  const noSha = evaluateWorkflowRunTrigger(runPayload({ head_sha: "" }));
  assert.equal(noSha.ok, false);
  assert.ok(noSha.reasons.some((r) => r.guard === "workflow-run-head-sha"));
  assert.equal(noSha.headSha, null);
});

test("candidatePrNumbers reads workflow_run.pull_requests (which may be EMPTY)", () => {
  assert.deepEqual(
    candidatePrNumbers(runPayload({ pull_requests: [{ number: 7 }] }), null),
    [7],
  );
  assert.deepEqual(
    candidatePrNumbers(runPayload({ pull_requests: [] }), null),
    [],
    "empty list → caller falls back to open-PR head-sha matching",
  );
  assert.deepEqual(candidatePrNumbers(runPayload(), 3), [3], "--pr override wins");
  assert.deepEqual(candidatePrNumbers(null, null), []);
});

// --- squash message (no author-controlled text) -------------------------------

test("squashCommitMessage is derived ONLY from PR number and head SHA", () => {
  const { commit_title, commit_message } = squashCommitMessage({
    prNumber: 42,
    headSha: HEAD,
  });
  assert.equal(commit_title, `PR #42 squash ${HEAD.slice(0, 7)}`);
  assert.ok(commit_message.includes("PR #42"));
  assert.ok(commit_message.includes(HEAD));
  // The function accepts no PR title/body/commit input at all, so hostile
  // author text cannot appear by construction:
  for (const hostile of [
    "Co-Authored-By: Evil <evil@example.com>",
    "Signed-off-by: attacker",
    "git push --force origin main",
    "BREAKING CHANGE",
  ]) {
    assert.ok(!commit_title.includes(hostile), `title must not carry: ${hostile}`);
    assert.ok(!commit_message.includes(hostile), `message must not carry: ${hostile}`);
  }
  // Deterministic: same inputs → same output (no timestamps, no randomness).
  assert.deepEqual(
    squashCommitMessage({ prNumber: 42, headSha: HEAD }),
    { commit_title, commit_message },
  );
});

// --- quality-gate workflow provenance ----------------------------------------

test("workflowRunIdFromDetailsUrl parses actions/runs ids and rejects other shapes", () => {
  assert.equal(
    workflowRunIdFromDetailsUrl("https://github.com/org/repo/actions/runs/12345"),
    12345,
  );
  assert.equal(
    workflowRunIdFromDetailsUrl("https://github.com/org/repo/actions/runs/12345/job/678"),
    12345,
  );
  // Legacy /runs/{id} URLs carry a CHECK-RUN id, not a workflow-run id —
  // never guessed at (fall back to the app-allowlist minimum instead):
  assert.equal(workflowRunIdFromDetailsUrl("https://github.com/org/repo/runs/99"), null);
  assert.equal(workflowRunIdFromDetailsUrl("https://example.com/whatever"), null);
  assert.equal(workflowRunIdFromDetailsUrl(""), null);
  assert.equal(workflowRunIdFromDetailsUrl(undefined), null);
});

test("quality-gate provenance from a NON-CI workflow path blocks auto-merge", () => {
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: HEAD,
    changedFiles: DOCS_FILES,
    pr: pr(),
    checkRuns: greenChecks(),
    gateWorkflowPath: ".github/workflows/nightly.yml",
  });
  assert.equal(decision.ok, false);
  assert.ok(guards(decision).includes("quality-gate-wrong-workflow"));
  const reason = decision.reasons.find((r) => r.guard === "quality-gate-wrong-workflow");
  assert.match(reason.why, /ci\.yml/);
});

test("quality-gate provenance from ci.yml passes; unavailable provenance keeps the minimum", () => {
  for (const gateWorkflowPath of [CI_WORKFLOW_PATH, null, undefined]) {
    const decision = evaluateAutoMerge({
      repository: REPO,
      headSha: HEAD,
      changedFiles: DOCS_FILES,
      pr: pr(),
      checkRuns: greenChecks(),
      ...(gateWorkflowPath === undefined ? {} : { gateWorkflowPath }),
    });
    assert.equal(decision.ok, true, `path=${String(gateWorkflowPath)} must pass`);
  }
});

// --- gatherEvidence provenance + main() end-to-end ---------------------------

test("gatherEvidence resolves the quality-gate workflow path from details_url", async () => {
  const fetchImpl = async (url) => {
    if (url === PR_URL) return jsonResponse(pr());
    if (url.includes("/check-runs")) {
      return jsonResponse({
        total_count: 1,
        check_runs: [
          {
            ...check("quality-gate", { id: 10 }),
            details_url: `https://github.com/${REPO}/actions/runs/777`,
          },
        ],
      });
    }
    if (url.includes("/actions/runs/777")) {
      return jsonResponse({ id: 777, path: CI_WORKFLOW_PATH, conclusion: "success" });
    }
    if (url.includes("/pulls/1/files")) return jsonResponse([{ filename: "docs/x.md" }]);
    throw new Error(`unexpected fetch: ${url}`);
  };
  const evidence = await gatherEvidence({
    repo: REPO,
    token: "token",
    number: 1,
    triggerHeadSha: HEAD,
    fetchImpl,
  });
  assert.equal(evidence.error, undefined);
  assert.equal(evidence.gateWorkflowPath, CI_WORKFLOW_PATH);
  const decision = evaluateAutoMerge({
    repository: REPO,
    headSha: evidence.headSha,
    changedFiles: evidence.changedFiles,
    pr: evidence.pr,
    checkRuns: evidence.checkRuns,
    gateWorkflowPath: evidence.gateWorkflowPath,
  });
  assert.equal(decision.ok, true);
});

test("gatherEvidence fails closed when the workflow run behind the gate cannot be read", async () => {
  const fetchImpl = async (url) => {
    if (url === PR_URL) return jsonResponse(pr());
    if (url.includes("/check-runs")) {
      return jsonResponse({
        total_count: 1,
        check_runs: [
          {
            ...check("quality-gate", { id: 10 }),
            details_url: `https://github.com/${REPO}/actions/runs/777`,
          },
        ],
      });
    }
    if (url.includes("/actions/runs/777")) return jsonResponse({ message: "boom" }, 500);
    throw new Error(`unexpected fetch: ${url}`);
  };
  const evidence = await gatherEvidence({
    repo: REPO,
    token: "token",
    number: 1,
    triggerHeadSha: HEAD,
    fetchImpl,
  });
  assert.equal(evidence.error?.guard, "quality-gate-workflow-unverified");
  assert.match(evidence.error.why, /fail closed/);
});

test("gatherEvidence leaves provenance null when details_url has no run id (minimum applies)", async () => {
  const fetchImpl = async (url) => {
    if (url === PR_URL) return jsonResponse(pr());
    if (url.includes("/check-runs")) {
      return jsonResponse({ total_count: 1, check_runs: [check("quality-gate", { id: 10 })] });
    }
    if (url.includes("/pulls/1/files")) return jsonResponse([{ filename: "docs/x.md" }]);
    throw new Error(`unexpected fetch: ${url}`);
  };
  const evidence = await gatherEvidence({
    repo: REPO,
    token: "token",
    number: 1,
    triggerHeadSha: HEAD,
    fetchImpl,
  });
  assert.equal(evidence.error, undefined);
  assert.equal(evidence.gateWorkflowPath, null);
});

function writeEventFile(payload) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "auto-merge-event-"));
  const file = path.join(dir, "event.json");
  writeFileSync(file, JSON.stringify(payload), "utf8");
  return file;
}

/** Full happy-path fetch router for main() with injected behavior switches. */
function mainFetch(calls, { dispatchStatus = 201 } = {}) {
  return async (url, options = {}) => {
    const method = options.method ?? "GET";
    calls.push({ url, method, body: options.body });
    if (url.includes("/pulls?state=open")) return jsonResponse([pr()]);
    if (url === PR_URL) return jsonResponse(pr());
    if (url.includes("/check-runs")) {
      return jsonResponse({
        total_count: 1,
        check_runs: [
          {
            ...check("quality-gate", { id: 10 }),
            details_url: `https://github.com/${REPO}/actions/runs/777`,
          },
        ],
      });
    }
    if (url.includes("/actions/runs/777")) {
      return jsonResponse({ id: 777, path: CI_WORKFLOW_PATH, conclusion: "success" });
    }
    if (url.includes("/pulls/1/files")) return jsonResponse([{ filename: "docs/x.md" }]);
    if (method === "PUT" && url.includes("/pulls/1/merge")) {
      return jsonResponse({ merged: true, sha: HEAD });
    }
    if (method === "POST" && url.includes("/production-verify.yml/dispatches")) {
      if (dispatchStatus >= 400) return jsonResponse({ message: "dispatch rejected" }, dispatchStatus);
      return jsonResponse({}, 201);
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

function mainEnv(payload) {
  const env = { GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: "token" };
  if (payload !== undefined) env.GITHUB_EVENT_PATH = writeEventFile(payload);
  return env;
}

test("main() resolves the PR by head SHA when workflow_run.pull_requests is EMPTY, merges with the explicit squash message, dispatches verify", async () => {
  const calls = [];
  const exitCode = await main({
    env: mainEnv(runPayload({ pull_requests: [] })),
    argv: [],
    fetchFn: mainFetch(calls),
  });
  assert.equal(exitCode, 0);
  assert.ok(
    calls.some((c) => c.url.includes("/pulls?state=open")),
    "PR must be resolved by head-SHA matching when pull_requests is empty",
  );
  const merge = calls.find((c) => c.method === "PUT" && c.url.includes("/merge"));
  assert.ok(merge, "merge must be called");
  const body = JSON.parse(merge.body);
  assert.equal(body.sha, HEAD, "merge guarded with the exact head SHA");
  assert.equal(body.merge_method, "squash");
  assert.equal(body.commit_title, `PR #1 squash ${HEAD.slice(0, 7)}`);
  assert.ok(body.commit_message.includes(HEAD));
  for (const hostile of ["Co-Authored-By", "Signed-off-by"]) {
    assert.ok(!body.commit_title.includes(hostile));
    assert.ok(!body.commit_message.includes(hostile));
  }
  assert.ok(
    calls.some((c) => c.method === "POST" && c.url.includes("production-verify.yml/dispatches")),
    "production-verify must be dispatched with the merge SHA",
  );
});

test("main() exits NONZERO and alerts when the production-verify dispatch fails — the merge stands", async () => {
  const calls = [];
  const exitCode = await main({
    env: mainEnv(runPayload()),
    argv: [],
    fetchFn: mainFetch(calls, { dispatchStatus: 500 }),
  });
  assert.equal(exitCode, 1, "dispatch failure must exit nonzero (not a silent warning)");
  const merge = calls.find((c) => c.method === "PUT" && c.url.includes("/merge"));
  assert.ok(merge, "the merge itself stands (never un-merged)");
  assert.ok(
    calls.some((c) => c.method === "POST" && c.url.includes("dispatches")),
    "the dispatch was attempted and failed",
  );
});

test("main() rejects a FORK workflow_run before making any API call", async () => {
  const calls = [];
  const exitCode = await main({
    env: mainEnv(
      runPayload({ head_repository: { id: 999999, full_name: "attacker/collections" } }),
    ),
    argv: [],
    fetchFn: async (url) => {
      calls.push(url);
      throw new Error(`no API call expected: ${url}`);
    },
  });
  assert.equal(exitCode, 0, "fork run is a fail-closed skip");
  assert.equal(calls.length, 0, "rejected before any evidence is read");
});

test("main() rejects non-CI paths, wrong events, and unsuccessful runs before any API call", async () => {
  for (const overrides of [
    { path: ".github/workflows/nightly.yml" },
    { event: "workflow_dispatch" },
    { conclusion: "failure" },
  ]) {
    const calls = [];
    const exitCode = await main({
      env: mainEnv(runPayload(overrides)),
      argv: [],
      fetchFn: async (url) => {
        calls.push(url);
        throw new Error(`no API call expected: ${url}`);
      },
    });
    assert.equal(exitCode, 0, JSON.stringify(overrides));
    assert.equal(calls.length, 0, `no API calls for ${JSON.stringify(overrides)}`);
  }
});

test("main() with a missing payload (and no --pr) skips fail-closed", async () => {
  const calls = [];
  const exitCode = await main({
    env: { GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: "token" }, // no GITHUB_EVENT_PATH
    argv: [],
    fetchFn: async (url) => {
      calls.push(url);
      throw new Error(`no API call expected: ${url}`);
    },
  });
  assert.equal(exitCode, 0);
  assert.equal(calls.length, 0);
});

test("operator --pr override bypasses payload validation but keeps every merge guard", async () => {
  const calls = [];
  const exitCode = await main({
    env: { GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: "token" }, // no event payload
    argv: ["--pr", "1"],
    fetchFn: mainFetch(calls),
  });
  assert.equal(exitCode, 0);
  const merge = calls.find((c) => c.method === "PUT" && c.url.includes("/merge"));
  assert.ok(merge, "operator override still merges only after full guard verification");
  const body = JSON.parse(merge.body);
  assert.equal(body.sha, HEAD);
});
