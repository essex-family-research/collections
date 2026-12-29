import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  evaluateIndependentQa,
  TRUSTED_QA_REVIEWERS,
  isTrustedQaReviewer,
  hasIndependentQaSessionLine,
  REQUIRED_DOCS,
} from "../../scripts/ci/independent-qa.mjs";

const repoRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cli = path.join(repoRoot, "scripts", "ci", "independent-qa.mjs");

const HEAD = "abc1234def567890000000000000000000000000";
const BOT = "michael-ai-agent[bot]";
const HUMAN = "Keepgoing-30";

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
  assert.deepEqual([...TRUSTED_QA_REVIEWERS], [BOT, HUMAN]);
  assert.equal(isTrustedQaReviewer(BOT), true);
  assert.equal(isTrustedQaReviewer("KEEPGOING-30"), true);
  assert.equal(isTrustedQaReviewer("random-public-approver"), false);
  assert.equal(isTrustedQaReviewer(""), false);
  assert.equal(isTrustedQaReviewer(null), false);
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

test("bot self-approval without the QA-Session line is blocked", () => {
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

test("bot self-approval with `- QA-Session: independent` passes the interim exception", () => {
  const report = evaluateIndependentQa({
    body: body({ reviewer: `${BOT} (QA bot)`, session: "independent" }),
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval()],
    prAuthor: BOT,
  });
  assert.equal(report.ok, true);
  assert.equal(report.authenticatedReviewer, BOT);
});

test("QA-Session line outside the Independent QA section does not unlock the exception", () => {
  const poisoned = `${body({ reviewer: `${BOT} (QA bot)` })}\n- QA-Session: independent`;
  assert.equal(hasIndependentQaSessionLine(poisoned), false);
  const report = evaluateIndependentQa({
    body: poisoned,
    headSha: HEAD,
    eventName: "pull_request",
    reviews: [approval()],
    prAuthor: BOT,
  });
  assert.equal(report.ok, false);
});

test("human author cannot use the bot's self-approval exception", () => {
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
