import test from "node:test";
import assert from "node:assert/strict";
import { decideEnrollment } from "../../scripts/ci/enroll-native-auto-merge.mjs";

const repo = { id: 42, full_name: "essex-family-research/collections" };
const run = {
  name: "CI",
  path: ".github/workflows/ci.yml",
  event: "pull_request",
  conclusion: "success",
  head_sha: "abc123",
  head_repository: { id: 42 },
};
const pr = {
  state: "open",
  draft: false,
  base: { ref: "main" },
  head: { sha: "abc123", repo: { full_name: repo.full_name } },
  user: { login: "Keepgoing-30" },
};

test("trusted exact-head application PR is enrolled in GitHub Native Auto-Merge", () => {
  assert.equal(decideEnrollment({ run, repo, pullRequest: pr, changedFiles: [{ filename: "src/app.ts" }] }).eligible, true);
});

test("failed, wrong-workflow, non-PR and fork runs are rejected", () => {
  for (const invalidRun of [
    { ...run, conclusion: "failure" },
    { ...run, path: ".github/workflows/other.yml" },
    { ...run, event: "push" },
    { ...run, head_repository: { id: 77 } },
  ]) {
    assert.equal(decideEnrollment({ run: invalidRun, repo, pullRequest: pr, changedFiles: [] }).eligible, false);
  }
});

test("draft, untrusted, stale-head and non-main PRs are rejected", () => {
  for (const invalidPr of [
    { ...pr, draft: true },
    { ...pr, user: { login: "outside-contributor" } },
    { ...pr, head: { ...pr.head, sha: "stale" } },
    { ...pr, base: { ref: "release" } },
    { ...pr, head: { ...pr.head, repo: { full_name: "contributor/fork" } } },
  ]) {
    assert.equal(decideEnrollment({ run, repo, pullRequest: invalidPr, changedFiles: [] }).eligible, false);
  }
});

test("delivery-policy edits, including rename-away paths, need owner enrollment", () => {
  for (const changedFiles of [
    [{ filename: ".github/workflows/ci.yml" }],
    [{ filename: "docs/retired.md", previous_filename: "scripts/ci/auto-merge.mjs" }],
    [{ filename: "astro.config.ts" }],
  ]) {
    assert.equal(decideEnrollment({ run, repo, pullRequest: pr, changedFiles }).eligible, false);
  }
});

test("missing or oversized changed-file evidence fails closed", () => {
  assert.equal(decideEnrollment({ run, repo, pullRequest: pr, changedFiles: null }).eligible, false);
  assert.equal(decideEnrollment({ run, repo, pullRequest: pr, changedFiles: Array.from({ length: 301 }, () => ({ filename: "src/a.ts" })) }).eligible, false);
});
