import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  evaluateSettings,
  DESIRED_POLICY,
} from "../../scripts/ci/check-github-settings.mjs";

const repoRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cli = path.join(repoRoot, "scripts", "ci", "check-github-settings.mjs");

const FREE_PLAN_INPUT = {
  repo: {
    full_name: "essex-family-research/collections",
    private: true,
    default_branch: "main",
    allow_auto_merge: false,
    allow_squash_merge: true,
    delete_branch_on_merge: false,
  },
  protection: { status: 403 },
  rulesets: { status: 403 },
};

test("Free-plan/private-repo state produces the documented blockers (live-verified shape)", () => {
  const report = evaluateSettings(FREE_PLAN_INPUT);
  assert.equal(report.safe, false);
  const ids = report.blockers.map((b) => b.id);
  assert.ok(ids.includes("auto-merge-disabled"));
  assert.ok(ids.includes("branch-protection-missing"));
  assert.ok(ids.includes("delete-branch-on-merge-off"));
  // Every blocker documents its fallback path
  for (const blocker of report.blockers) {
    assert.ok(
      blocker.fallback && blocker.fallback.length > 10,
      `${blocker.id} needs a fallback`,
    );
  }
  assert.ok(report.recommended.length > 0);
  assert.equal(report.repository.private, true);
});

test("squash merge is detected as available", () => {
  const report = evaluateSettings(FREE_PLAN_INPUT);
  assert.equal(report.settings.squashMerge.configured, true);
});

const VERIFIED_PROTECTION = {
  required_status_checks: {
    strict: true,
    checks: [{ context: "quality-gate", app_id: 15368 }],
  },
  required_pull_request_reviews: { required_approving_review_count: 0 },
  enforce_admins: { enabled: true },
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false },
};

test("hypothetical protected configuration with app-pinned required quality-gate is safe", () => {
  const report = evaluateSettings({
    repo: {
      ...FREE_PLAN_INPUT.repo,
      private: false,
      allow_auto_merge: true,
      delete_branch_on_merge: true,
    },
    protection: { status: 200, body: VERIFIED_PROTECTION },
    rulesets: { status: 200, body: [] },
  });
  assert.equal(report.safe, true, JSON.stringify(report.blockers));
  assert.deepEqual(report.settings.requiredChecks.configured, ["quality-gate"]);
});

test("status context without a trusted app or strict base cannot enable merge", () => {
  const report = evaluateSettings({
    repo: {
      ...FREE_PLAN_INPUT.repo,
      allow_auto_merge: true,
      delete_branch_on_merge: true,
    },
    protection: {
      status: 200,
      body: {
        ...VERIFIED_PROTECTION,
        required_status_checks: {
          strict: false,
          checks: [{ context: "quality-gate" }],
        },
      },
    },
  });
  assert.equal(report.safe, false);
  assert.ok(
    report.blockers.some((b) => b.id === "trusted-required-check-missing"),
  );
  assert.ok(report.blockers.some((b) => b.id === "strict-up-to-date"));
});

test("protection present but quality-gate not required => blocker", () => {
  const report = evaluateSettings({
    repo: {
      ...FREE_PLAN_INPUT.repo,
      allow_auto_merge: true,
      delete_branch_on_merge: true,
    },
    protection: {
      status: 200,
      body: {
        required_status_checks: { checks: [{ context: "some-other-check" }] },
      },
    },
    rulesets: { status: 200, body: [{}] },
  });
  assert.equal(report.safe, false);
  assert.ok(
    report.blockers.some((b) => b.id === "trusted-required-check-missing"),
  );
});

test("404 on a public repository means main is unprotected, not plan unavailability", () => {
  const report = evaluateSettings({
    ...FREE_PLAN_INPUT,
    repo: { ...FREE_PLAN_INPUT.repo, private: false },
    protection: { status: 404 },
    rulesets: { status: 200, body: [] },
  });
  assert.equal(report.safe, false);
  assert.ok(
    report.blockers.some(
      (b) =>
        b.id === "branch-protection-missing" &&
        b.detail.includes("not protected"),
    ),
  );
});

test("desired policy documents quality-gate as the required check", () => {
  assert.deepEqual(DESIRED_POLICY.requiredChecks, ["quality-gate"]);
  assert.equal(DESIRED_POLICY.allowAutoMerge, true);
  assert.equal(DESIRED_POLICY.squashMerge, true);
});

test("CLI runs read-only and reports without --strict", () => {
  const run = spawnSync(process.execPath, [cli], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  // Either it produced a report (0) or gh is unavailable (2) — never mutates.
  assert.ok(
    [0, 2].includes(run.status),
    `unexpected exit ${run.status}: ${run.stderr}`,
  );
  if (run.status === 0) {
    const report = JSON.parse(run.stdout);
    assert.equal(report.schema, "essex-collections.github-settings.v1");
    assert.ok(Array.isArray(report.blockers));
  }
});
