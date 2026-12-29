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
  fetchPullRequestFiles,
  gatherEvidence,
  dispatchProductionVerify,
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
    "cloudflare.config.js",
    "cloudflare.config.mjs",
    "astro.config.mjs",
    "astro.config.ts",
    "wrangler.toml",
    "wrangler.json",
    "wrangler.jsonc",
    "wrangler-staging.toml",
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
  assert.ok(DELIVERY_POLICY_PATTERNS.length >= 6);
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

test("gatherEvidence fails closed when the head moved since the suite payload", async () => {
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
    suiteHeadSha: OTHER_SHA,
    fetchImpl,
  });
  assert.equal(evidence.error?.guard, "head-moved-since-suite");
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
    suiteHeadSha: HEAD,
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
        suiteHeadSha: HEAD,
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
    suiteHeadSha: HEAD,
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
    suiteHeadSha: HEAD,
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
