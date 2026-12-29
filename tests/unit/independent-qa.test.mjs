import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  evaluateIndependentQa,
  fetchReviewEvidence,
  latestDecisiveReviews,
  findBlockingChangesRequested,
  TRUSTED_QA_REVIEWERS,
  isTrustedQaReviewer,
  REQUIRED_DOCS,
} from "../../scripts/ci/independent-qa.mjs";

const repoRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cli = path.join(repoRoot, "scripts", "ci", "independent-qa.mjs");

const HEAD = "abc1234def567890000000000000000000000000";
const BOT = "michael-ai-agent[bot]";
const HUMAN = "Keepgoing-30";
const QA_BOT = "michael-ai-qa[bot]";

function body({
  reviewer = "qa-agent (independent QA agent)",
  verdict = "PASS",
  commit = HEAD,
  session = null,
} = {}) {
  return [
    "## Summary",
    "Some change.",
    "",
    "## Independent QA",
    `- Reviewer: ${reviewer}`,
    `- Verdict: ${verdict}`,
    `- Commit: ${commit}`,
    ...(session ? [`- QA-Session: ${session}`] : []),
    "- Findings: none",
    "",
    "## Risk",
    "critical",
  ].join("\n");
}

test("self-attested PR body never satisfies independent QA", () => {
  const report = evaluateIndependentQa({
    body: body(),
    headSha: HEAD,
    eventName: "pull_request",
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /author-editable/);
  assert.equal(report.mode, "pr");
  assert.match(report.reviewer, /qa-agent/);
});

test("short-sha PR attestation is still untrusted", () => {
  const report = evaluateIndependentQa({
    body: body({ commit: "abc1234" }),
    headSha: HEAD,
    eventName: "pull_request",
  });
  assert.equal(report.ok, false);
});

test("missing Independent QA section fails", () => {
  const report = evaluateIndependentQa({
    body: "## Summary\nnothing here",
    headSha: HEAD,
    eventName: "pull_request",
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /Independent QA/);
});

test("missing body fails", () => {
  const report = evaluateIndependentQa({
    body: null,
    headSha: HEAD,
    eventName: "pull_request",
  });
  assert.equal(report.ok, false);
});

test("FAIL verdict fails the gate", () => {
  const report = evaluateIndependentQa({
    body: body({ verdict: "FAIL" }),
    headSha: HEAD,
    eventName: "pull_request",
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /not PASS/);
});

test("stale commit (older push) fails the gate", () => {
  const report = evaluateIndependentQa({
    body: body({ commit: "000000011111111" }),
    headSha: HEAD,
    eventName: "pull_request",
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /stale/i);
});

test("missing reviewer line fails", () => {
  const bad = body().replace("- Reviewer: qa-agent (independent QA agent)\n", "");
  const report = evaluateIndependentQa({
    body: bad,
    headSha: HEAD,
    eventName: "pull_request",
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /Reviewer/);
});

test("missing commit line fails", () => {
  const bad = body().replace(new RegExp(`- Commit: ${HEAD}\\n`), "");
  const report = evaluateIndependentQa({
    body: bad,
    headSha: HEAD,
    eventName: "pull_request",
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /Commit/);
});

test("section extraction stops at the next heading", () => {
  const report = evaluateIndependentQa({
    body: body(),
    headSha: HEAD,
    eventName: "pull_request",
  });
  assert.equal(report.ok, false);
  // "## Risk" content must not be parsed as part of the attestation:
  const poisoned = body().replace(
    "- Findings: none",
    "- Findings: none\n- Verdict: FAIL",
  );
  const report2 = evaluateIndependentQa({
    body: poisoned,
    headSha: HEAD,
    eventName: "pull_request",
  });
  // first verdict (PASS) still wins because Findings is the last line; FAIL
  // must not be misread as the verdict line order is Verdict before Findings.
  assert.equal(report2.ok, false);
});

test("non-PR events require independent QA even when static docs exist", () => {
  const present = () => true;
  const missing = (rel) => rel !== "docs/ci/rollback.md";

  const ok = evaluateIndependentQa({
    eventName: "workflow_dispatch",
    fileExists: present,
  });
  assert.equal(ok.ok, false);
  assert.match(ok.why, /no authenticated independent QA/);
  assert.equal(ok.mode, "static");

  const notOk = evaluateIndependentQa({
    eventName: "workflow_dispatch",
    fileExists: missing,
  });
  assert.equal(notOk.ok, false);
  assert.match(notOk.why, /rollback\.md/);
});

test("required docs list covers the documented CI surface", () => {
  for (const doc of [
    "docs/ci/overview.md",
    "docs/ci/ci-pipeline.md",
    "docs/ci/rollback.md",
    "docs/ci/self-healing.md",
  ]) {
    assert.ok(REQUIRED_DOCS.includes(doc), doc);
  }
});

test("CLI fails closed with no PR body in a pull_request context", () => {
  const run = spawnSync(process.execPath, [cli], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: "pull_request",
      PR_BODY: "",
      HEAD_SHA: HEAD,
    },
  });
  assert.notEqual(run.status, 0);
});

test("CLI blocks self-attested PR body", () => {
  const run = spawnSync(process.execPath, [cli], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: "pull_request",
      PR_BODY: body(),
      HEAD_SHA: HEAD,
    },
  });
  assert.notEqual(run.status, 0, run.stdout + run.stderr);
});

const approval = (overrides = {}) => ({
  user: { login: BOT, type: "User" },
  state: "APPROVED",
  commit_id: HEAD,
  ...overrides,
});

test("trusted QA reviewer allowlist is exported and matched case-insensitively", () => {
  assert.deepEqual([...TRUSTED_QA_REVIEWERS], [BOT, HUMAN, QA_BOT]);
  assert.equal(isTrustedQaReviewer(BOT), true);
  assert.equal(isTrustedQaReviewer("KEEPGOING-30"), true);
  assert.equal(isTrustedQaReviewer("MICHAEL-AI-QA[BOT]"), true);
  assert.equal(isTrustedQaReviewer(QA_BOT), true);
  assert.equal(isTrustedQaReviewer("random-public-approver"), false);
  assert.equal(isTrustedQaReviewer(""), false);
  assert.equal(isTrustedQaReviewer(null), false);
});

test("michael-ai-qa[bot] approval on the exact head SHA passes independent QA", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: `${QA_BOT} (Michael-AI-QA bot)` }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval({ user: { login: QA_BOT, type: "Bot" } })],
    prAuthor: "pr-author",
  });
  assert.equal(report.ok, true);
  assert.equal(report.authenticatedReviewer, QA_BOT);
});

test("michael-ai-qa[bot] self-approval of its own PR is blocked", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: `${QA_BOT} (Michael-AI-QA bot)` }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval({ user: { login: QA_BOT, type: "Bot" } })],
    prAuthor: QA_BOT,
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /self-approval/);
});

test("authenticated APPROVED review by a trusted reviewer on exact head satisfies independent QA", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: `${BOT} (QA bot)` }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval()],
    prAuthor: "pr-author",
  });
  assert.equal(report.ok, true);
  assert.equal(report.authenticatedReviewer, BOT);
});

test("bot approving Keepgoing-30's PR satisfies independent QA", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: `${BOT} (QA bot)` }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval()],
    prAuthor: HUMAN,
  });
  assert.equal(report.ok, true);
});

test("Keepgoing-30 approving the bot's PR satisfies independent QA", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: HUMAN }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval({ user: { login: HUMAN, type: "User" } })],
    prAuthor: BOT,
  });
  assert.equal(report.ok, true);
  assert.equal(report.authenticatedReviewer, HUMAN);
});

test("random public approver is blocked even when named in the PR body", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: "random-public-approver (helpful onlooker)" }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval({ user: { login: "random-public-approver", type: "User" } })],
    prAuthor: "pr-author",
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /TRUSTED_QA_REVIEWERS/);
});

test("bot self-approval is blocked (interim exception removed)", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: `${BOT} (QA bot)` }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval()],
    prAuthor: BOT,
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /self-approval/);
});

test("a `- QA-Session: independent` line does not unlock self-approval (exception removed)", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: `${BOT} (QA bot)`, session: "independent" }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval()],
    prAuthor: BOT,
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /self-approval/);
});

test("QA-Session line outside the Independent QA section grants nothing", () => {
  const poisoned = `${body({ reviewer: `${BOT} (QA bot)` })}\n- QA-Session: independent`;
  const report = evaluateIndependentQa({
    body: poisoned,
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval()],
    prAuthor: BOT,
  });
  assert.equal(report.ok, false);
});

test("human self-approval is blocked (no exception exists)", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: HUMAN, session: "independent" }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval({ user: { login: HUMAN, type: "User" } })],
    prAuthor: HUMAN,
  });
  assert.equal(report.ok, false);
});

test("approval on a stale commit does not satisfy independent QA", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: `${BOT} (QA bot)` }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval({ commit_id: "0000000111111111111111111111111111111111" })],
    prAuthor: "pr-author",
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /no authenticated APPROVED/);
});

test("PR author cannot be the independent reviewer", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: "pr-author" }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval({ user: { login: "pr-author", type: "User" } })],
    prAuthor: "pr-author",
  });
  assert.equal(report.ok, false);
});

test("later CHANGES_REQUESTED revokes an earlier approval", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: `${BOT} (QA bot)` }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval(), approval({ state: "CHANGES_REQUESTED" })],
    prAuthor: "pr-author",
  });
  assert.equal(report.ok, false);
});

// --- Cross-reviewer revocation + defensive ordering (round-4) -----------------

test("CHANGES_REQUESTED from ANY other reviewer blocks even while a trusted approval stands", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: `${BOT} (QA bot)` }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [
      // The trusted QA bot approved the exact head…
      approval({
        id: 1,
        submitted_at: "2026-12-28T10:00:00Z",
      }),
      // …but an unrelated reviewer's latest decisive review requests changes.
      {
        id: 2,
        submitted_at: "2026-12-28T11:00:00Z",
        state: "CHANGES_REQUESTED",
        commit_id: HEAD,
        user: { login: "another-reviewer", type: "User" },
      },
    ],
    prAuthor: "pr-author",
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /CHANGES_REQUESTED/);
  assert.match(report.why, /any reviewer/);
});

test("CHANGES_REQUESTED by an UNTRUSTED reviewer still blocks (any user)", () => {
  assert.equal(
    findBlockingChangesRequested([
      approval(),
      {
        id: 2,
        submitted_at: "2026-12-28T11:00:00Z",
        state: "CHANGES_REQUESTED",
        commit_id: HEAD,
        user: { login: "random-public-approver", type: "User" },
      },
    ])?.user?.login,
    "random-public-approver",
  );
});

test("dismissal of the approval blocks even when listed BEFORE the approval", () => {
  // Array order is reverse-chronological: the dismissal (id 2, later
  // submitted_at) comes first. Sorting must still make it the reviewer's
  // latest decisive review, revoking the approval.
  const report = evaluateIndependentQa({
    body: body({ reviewer: `${BOT} (QA bot)` }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [
      {
        id: 2,
        submitted_at: "2026-12-28T11:00:00Z",
        state: "DISMISSED",
        commit_id: HEAD,
        user: { login: BOT },
      },
      approval({ id: 1, submitted_at: "2026-12-28T10:00:00Z" }),
    ],
    prAuthor: "pr-author",
  });
  assert.equal(report.ok, false);
  assert.match(report.why, /no authenticated APPROVED/);
});

test("a chronologically-latest approval wins regardless of array order", () => {
  // Same reviewer: CHANGES_REQUESTED FIRST (older), approval SECOND (newer)
  // — but the array lists the approval before the older changes-requested.
  // Defensive sorting must pick the approval as the latest decisive review.
  const report = evaluateIndependentQa({
    body: body({ reviewer: `${BOT} (QA bot)` }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [
      approval({ id: 2, submitted_at: "2026-12-28T12:00:00Z" }),
      approval({
        id: 1,
        submitted_at: "2026-12-28T11:00:00Z",
        state: "CHANGES_REQUESTED",
      }),
    ],
    prAuthor: "pr-author",
  });
  assert.equal(report.ok, true);
  assert.equal(report.authenticatedReviewer, BOT);
});

test("latestDecisiveReviews sorts by submitted_at then id, one entry per reviewer", () => {
  const ordered = latestDecisiveReviews([
    approval({ id: 5, submitted_at: "2026-12-28T12:00:00Z" }),
    approval({
      id: 4,
      submitted_at: "2026-12-28T11:00:00Z",
      state: "CHANGES_REQUESTED",
      user: { login: BOT },
    }),
    approval({ id: 9, submitted_at: "2026-12-28T13:00:00Z", user: { login: HUMAN } }),
  ]);
  assert.equal(ordered.length, 2, "one latest decisive review per reviewer");
  const bot = ordered.find((r) => r.user.login.toLowerCase() === BOT.toLowerCase());
  assert.equal(bot.id, 5, "the newer approval must win for the bot");
  // COMMENTED reviews are not decisive and are ignored:
  assert.equal(
    latestDecisiveReviews([
      { id: 1, state: "COMMENTED", user: { login: "x" } },
    ]).length,
    0,
  );
});

// --- Review evidence pagination (fail-closed) --------------------------------

test("fetchReviewEvidence reads ALL review pages", async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    const page = Number(new URL(url).searchParams.get("page"));
    return {
      ok: true,
      status: 200,
      json: async () =>
        page === 1
          ? Array.from({ length: 100 }, (_, i) => ({ id: i, state: "COMMENTED" }))
          : [{ id: 100, state: "APPROVED" }],
    };
  };
  const evidence = await fetchReviewEvidence(
    { GITHUB_REPOSITORY: "essex-family-research/collections", PR_NUMBER: "1" },
    fetchImpl,
  );
  assert.equal(evidence.reviews.length, 101, "page-2 review must be visible");
  assert.equal(urls.length, 2);
  assert.match(urls[0], /per_page=100&page=1/);
  assert.match(urls[1], /per_page=100&page=2/);
});

test("fetchReviewEvidence fails closed on an HTTP error", async () => {
  const fetchImpl = async () => ({ ok: false, status: 503, json: async () => ({}) });
  await assert.rejects(
    () =>
      fetchReviewEvidence(
        { GITHUB_REPOSITORY: "o/r", PR_NUMBER: "1" },
        fetchImpl,
      ),
    /HTTP 503/,
  );
});

test("fetchReviewEvidence fails closed when the pagination cap is hit", async () => {
  // Every page comes back full → past the cap the list may be truncated, so
  // the fetch must throw instead of returning possibly-incomplete evidence.
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => Array.from({ length: 100 }, (_, i) => ({ id: i })),
  });
  await assert.rejects(
    () =>
      fetchReviewEvidence(
        { GITHUB_REPOSITORY: "o/r", PR_NUMBER: "1" },
        fetchImpl,
      ),
    /pagination cap exceeded/,
  );
});

test("fetchReviewEvidence without repo/PR context never fetches", async () => {
  let called = false;
  const evidence = await fetchReviewEvidence({}, async () => {
    called = true;
    throw new Error("must not fetch");
  });
  assert.equal(evidence.reviews, null);
  assert.equal(called, false);
});

test("approval by a reviewer not named in the attestation does not pass", () => {
  const report = evaluateIndependentQa({
    body: body(),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval({ user: { login: "someone-else", type: "User" } })],
    prAuthor: "pr-author",
  });
  assert.equal(report.ok, false);
});
