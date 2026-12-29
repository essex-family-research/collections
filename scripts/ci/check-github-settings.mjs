#!/usr/bin/env node
/**
 * Read-only GitHub repository settings inspector.
 *
 * Reports whether the desired auto-merge / branch-protection / ruleset policy
 * (docs/ci/github-settings.md) is actually available on this repository's
 * plan, and emits an explicit blocker when it is not. NEVER mutates settings —
 * this is an evidence tool, not a configuration tool.
 *
 * Usage:
 *   node scripts/ci/check-github-settings.mjs [--repo o/r] [--strict]
 * Exit: 0 = report produced; with --strict: 0 = no blockers, 1 = blockers.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DESIRED_POLICY = Object.freeze({
  allowAutoMerge: true,
  requirePullRequest: true,
  requiredChecks: ["quality-gate"],
  squashMerge: true,
  blockForcePush: true,
  blockMainDeletion: true,
  autoDeleteBranches: true,
});

/**
 * Pure evaluation of inspected settings.
 * @param {{repo: object, protection: {status:number, body?:any}, rulesets: {status:number, body?:any}}} input
 *   protection/rulesets are raw API attempts: status 200 = available,
 *   403/404 = unavailable on this plan.
 */
export function evaluateSettings(input) {
  const repo = input.repo ?? {};
  const protection = input.protection ?? { status: 0 };
  const rulesets = input.rulesets ?? { status: 0 };
  const blockers = [];
  const settings = {};

  settings.allowAutoMerge = {
    desired: DESIRED_POLICY.allowAutoMerge,
    configured: repo.allow_auto_merge === true,
    detected: repo.allow_auto_merge,
  };
  if (!settings.allowAutoMerge.configured) {
    blockers.push({
      id: "auto-merge-disabled",
      detail:
        "allow_auto_merge is false; native Auto-Merge has not been enabled.",
      fallback:
        "Enable only after server-enforced protection, trusted checks, and independent QA have been verified.",
    });
  }

  settings.squashMerge = {
    desired: true,
    configured: repo.allow_squash_merge !== false,
  };
  settings.deleteBranchOnMerge = {
    desired: DESIRED_POLICY.autoDeleteBranches,
    configured: repo.delete_branch_on_merge === true,
  };
  if (!settings.deleteBranchOnMerge.configured) {
    blockers.push({
      id: "delete-branch-on-merge-off",
      detail:
        "delete_branch_on_merge is false; merge-pr compensates with --delete-branch on every merge.",
      fallback: "scripts/ci/merge-pr.mjs always passes --delete-branch.",
    });
  }

  const protectionOk = protection.status === 200 && protection.body != null;
  const branch = protection.body ?? {};
  settings.branchProtection = {
    desired: true,
    available: protection.status === 200,
    httpStatus: protection.status || null,
    configured: protectionOk,
  };
  if (!protectionOk) {
    blockers.push({
      id: "branch-protection-missing",
      detail: `GET /branches/main/protection returned HTTP ${protection.status || "error"}; ${protection.status === 404 ? "main is not protected" : "protection could not be verified"}.`,
      fallback:
        "Configure and verify PR-only protection before enabling merge.",
    });
  }

  const checks = Array.isArray(branch.required_status_checks?.checks)
    ? branch.required_status_checks.checks
    : [];
  settings.requiredChecks = {
    desired: DESIRED_POLICY.requiredChecks,
    configured: checks.map((check) => check.context),
  };
  const protectedFields = [
    ["pr-required", branch.required_pull_request_reviews != null],
    [
      "zero-approvals",
      branch.required_pull_request_reviews?.required_approving_review_count ===
        0,
    ],
    ["strict-up-to-date", branch.required_status_checks?.strict === true],
    ["admins-enforced", branch.enforce_admins?.enabled === true],
    ["force-push-blocked", branch.allow_force_pushes?.enabled === false],
    ["deletion-blocked", branch.allow_deletions?.enabled === false],
  ];
  for (const [id, configured] of protectedFields) {
    if (protectionOk && !configured) {
      blockers.push({
        id,
        detail: `main protection does not verify ${id}`,
        fallback: "Configure and recheck GitHub branch protection.",
      });
    }
  }
  for (const required of DESIRED_POLICY.requiredChecks) {
    if (
      protectionOk &&
      !checks.some(
        (check) =>
          check.context === required &&
          Number.isSafeInteger(check.app_id) &&
          check.app_id > 0,
      )
    ) {
      blockers.push({
        id: "trusted-required-check-missing",
        detail: `main must require ${required} from a specific verified GitHub App ID`,
        fallback:
          "Wait for an authentic CI run, pin the required context to its verified GitHub Actions app ID, and recheck.",
      });
    }
  }

  settings.rulesets = {
    desired: false,
    available: rulesets.status === 200,
    httpStatus: rulesets.status || null,
    configured:
      rulesets.status === 200 &&
      Array.isArray(rulesets.body) &&
      rulesets.body.length > 0,
  };

  const recommended = blockers.length
    ? [
        "Configure PR-only protection, strict up-to-date checks pinned to a verified GitHub Actions app ID, and Auto-Merge; keep live merging blocked until independent QA verifies enforcement.",
        "Do not push directly to main or treat unprotected green CI as sufficient to merge.",
      ]
    : [];

  return {
    schema: "essex-collections.github-settings.v1",
    repository: {
      fullName: repo.full_name ?? null,
      private: repo.private ?? null,
      defaultBranch: repo.default_branch ?? null,
    },
    settings,
    blockers,
    recommended,
    safe: blockers.length === 0,
    inspectedAt: new Date().toISOString(),
  };
}

function ghJson(args) {
  const out = execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  return JSON.parse(out);
}

function ghProbe(args) {
  try {
    const out = execFileSync("gh", args, {
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 200, body: safeParse(out) };
  } catch (err) {
    const match = /HTTP (\d{3})/.exec(String(err.stderr ?? err.message ?? ""));
    return {
      status: match ? Number(match[1]) : 0,
      body: null,
      error: String(err.message).slice(0, 300),
    };
  }
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseArgs(argv) {
  const args = { repo: null, strict: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repo") args.repo = argv[++i];
    else if (a === "--strict") args.strict = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`check-github-settings: ${err.message}`);
    process.exit(2);
  }
  if (args.help) {
    console.log("check-github-settings.mjs [--repo o/r] [--strict]");
    process.exit(0);
  }

  try {
    const repoSlug =
      args.repo ??
      ghJson(["repo", "view", "--json", "nameWithOwner"]).nameWithOwner;
    const repo = ghJson(["api", `repos/${repoSlug}`]);
    const protection = ghProbe([
      "api",
      `repos/${repoSlug}/branches/main/protection`,
    ]);
    const rulesets = ghProbe(["api", `repos/${repoSlug}/rulesets`]);

    const report = evaluateSettings({ repo, protection, rulesets });
    console.log(JSON.stringify(report, null, 2));
    console.error(
      `check-github-settings: ${report.blockers.length} blocker(s)`,
    );
    for (const blocker of report.blockers)
      console.error(`  - [${blocker.id}] ${blocker.detail}`);
    if (args.strict) process.exit(report.safe ? 0 : 1);
    process.exit(0);
  } catch (err) {
    console.error(`check-github-settings: error: ${err.message}`);
    process.exit(2);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
