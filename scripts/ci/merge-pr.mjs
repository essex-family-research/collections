#!/usr/bin/env node
/**
 * Gated merge — an additional client-side check, never a replacement for
 * server-enforced branch protection and required checks.
 *
 * Run this from a CLEAN, TRUSTED checkout of main — the local classification
 * it computes uses the local scripts/ci/risk-engine.mjs, NOT the PR's copy,
 * which is what makes it an independent anchor against a PR that weakens its
 * own workflow/classifier (Scenario J).
 *
 * Guards (all must hold for the EXACT merge candidate):
 *   1. PR is open and targets main.
 *   2. No conflicts (mergeable_state not dirty/blocked).
 *   3. quality-gate check exists and succeeded for the PR head.
 *   4. EVERY check in the rollup completed successfully (pending/failure
 *      blocks; skipped/neutral are accepted only for non-required jobs).
 *   5. Local independent classification: every gate required by the LOCAL
 *      deterministic rules has its CI job check present and successful.
 *      A Critical change additionally requires security-review + independent-qa.
 *   6. Freshness: the successful CI run corresponds to the CURRENT merge
 *      candidate (refs/pull/N/merge), and that merge commit contains the
 *      current main tip — no stale results (Scenario L).
 *
 * Usage:
 *   node scripts/ci/merge-pr.mjs --pr <n> [--repo o/r] [--dry-run]
 *                                 [--update-branch] [--ledger-task <id>]
 * Exit codes: 0 = merged (or would merge in dry-run); 1 = blocked; 2 = checks
 * pending/wait; 3 = usage or API error; 4 = update-branch triggered (re-run).
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { GATE_TO_JOB } from "./aggregate-quality-gate.mjs";

import { recordTask } from "./task-ledger.mjs";

const OK_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

/**
 * Pure merge decision.
 * @param {{pr: object, checks: Array<{name,status,conclusion}>,
 *          local: {riskLevel, gates}, repoSettings: {allowAutoMerge},
 *          mergeRun: {headSha, parents: string[]}|null, currentMainSha: string}} input
 */
export function evaluateMergeDecision(input) {
  const reasons = [];
  const pr = input.pr ?? {};
  const checks = Array.isArray(input.checks) ? input.checks : [];
  const local = input.local ?? null;
  const settings = input.repoSettings ?? { allowAutoMerge: false };

  // Client-side checks cannot stop an admin token or a PR from changing its
  // own workflow. Refuse all merges until independent server enforcement is
  // verified, even when the reported CI checks are green.
  if (settings.verifiedBranchProtection !== true) {
    reasons.push({
      guard: "server-protection-unverified",
      why: "required checks and PR-only merges are not independently enforced on main",
    });
  }

  // 1. PR shape
  if (pr.state !== "OPEN")
    reasons.push({
      guard: "pr-state",
      why: `PR is ${pr.state ?? "unknown"}, not OPEN`,
    });
  if (pr.baseRefName !== "main")
    reasons.push({
      guard: "base-branch",
      why: `base is ${pr.baseRefName ?? "unknown"}, expected main`,
    });

  // 2. Conflicts / blocked states
  const state = String(pr.mergeStateStatus ?? "").toUpperCase();
  if (pr.mergeable === false || state === "DIRTY" || state === "BLOCKED") {
    reasons.push({
      guard: "conflicts",
      why: `mergeable_state=${state || "dirty"} — resolve conflicts first`,
    });
  }

  // 3. quality-gate present and successful
  const byName = new Map(checks.map((c) => [c.name, c]));
  const gate = byName.get("quality-gate");
  if (!gate) {
    reasons.push({
      guard: "quality-gate-missing",
      why: "quality-gate check not found for this head",
    });
  } else if (String(gate.conclusion).toLowerCase() !== "success") {
    reasons.push({
      guard: "quality-gate-not-success",
      why: `quality-gate is ${gate.status ?? "?"}/${gate.conclusion ?? "pending"}`,
    });
  }

  // 4. every reported check completed successfully
  for (const check of checks) {
    const conclusion = String(check.conclusion ?? "").toLowerCase();
    const completed = String(check.status ?? "").toLowerCase() === "completed";
    if (
      !completed ||
      check.conclusion === null ||
      check.conclusion === undefined
    ) {
      reasons.push({
        guard: "checks-pending",
        why: `check ${check.name} is ${check.status ?? "pending"} — wait for CI`,
      });
    } else if (!OK_CONCLUSIONS.has(conclusion)) {
      reasons.push({
        guard: "check-failed",
        why: `check ${check.name} concluded ${conclusion}`,
      });
    }
  }
  if (checks.length === 0) {
    reasons.push({
      guard: "no-checks",
      why: "no checks reported for this PR head",
    });
  }

  // 5. local independent classification cross-check
  if (!local || !local.riskLevel || typeof local.gates !== "object") {
    reasons.push({
      guard: "local-classification",
      why: "local classification unavailable — cannot verify independently",
    });
  } else {
    const requiredJobs = Object.entries(local.gates)
      .filter(([, required]) => required === true)
      .map(([gateKey]) => GATE_TO_JOB[gateKey])
      .filter(Boolean);
    requiredJobs.push("quality-gate");
    for (const job of new Set(requiredJobs)) {
      const check = byName.get(job);
      if (!check) {
        reasons.push({
          guard: "required-check-missing",
          why: `local ${local.riskLevel} rules require check "${job}" but it is absent`,
        });
      } else if (String(check.conclusion).toLowerCase() !== "success") {
        reasons.push({
          guard: "required-check-not-success",
          why: `required check "${job}" concluded ${check.conclusion}`,
        });
      }
    }
    if (local.riskLevel === "critical") {
      for (const job of ["security-review", "independent-qa"]) {
        const check = byName.get(job);
        if (!check || String(check.conclusion).toLowerCase() !== "success") {
          reasons.push({
            guard: "critical-needs-independent-qa",
            why: `Critical change without successful ${job}`,
          });
        }
      }
    }
  }

  // 6. freshness of the merge candidate
  const currentMainSha = input.currentMainSha ?? null;
  const mergeRun = input.mergeRun ?? null;
  if (!currentMainSha) {
    reasons.push({
      guard: "main-unresolved",
      why: "could not resolve current main tip",
    });
  } else if (!mergeRun) {
    reasons.push({
      guard: "no-ci-for-merge-candidate",
      why: "no CI run for the current refs/pull/N/merge — if main moved, run update-branch; if the head was just pushed, wait for checks",
    });
  } else if (
    !Array.isArray(mergeRun.parents) ||
    mergeRun.parents.length !== 2 ||
    mergeRun.parents[0] !== currentMainSha ||
    mergeRun.parents[1] !== pr.headRefOid
  ) {
    reasons.push({
      guard: "stale-base",
      why: `CI merge candidate does not contain current main ${currentMainSha.slice(0, 7)} and PR head ${String(pr.headRefOid).slice(0, 7)} as exact ordered parents — update the branch`,
    });
  }

  const ok = reasons.length === 0;
  let action = "blocked";
  if (ok) action = settings.allowAutoMerge ? "auto-merge" : "merge";

  return {
    schema: "essex-collections.merge.v1",
    ok,
    action,
    reasons,
    riskLevel: local?.riskLevel ?? null,
    headRefOid: pr.headRefOid ?? null,
    autoMergeAvailable: settings.allowAutoMerge === true,
    note:
      !ok &&
      reasons.some((reason) => reason.guard === "server-protection-unverified")
        ? "Upgrade the GitHub plan or change repository visibility only with owner approval; client-side checks cannot protect main."
        : null,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function ghJson(args) {
  const out = execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(out);
}

function ghRun(args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "inherit", "inherit"],
  });
}

function gitText(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  }).trim();
}

function resolveRepo(repo) {
  if (repo) return repo;
  return ghJson(["repo", "view", "--json", "nameWithOwner"]).nameWithOwner;
}

function lsRemote(ref) {
  try {
    const out = gitText(["ls-remote", "origin", ref]);
    if (!out) return null;
    return out.split("\n")[0].split("\t")[0] || null;
  } catch {
    return null;
  }
}

function classifyLocally(base, headRef) {
  const out = execFileSync(
    process.execPath,
    [
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "classify-risk.mjs",
      ),
      "--base",
      base,
      "--head",
      headRef,
    ],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
  return JSON.parse(out);
}

function parseArgs(argv) {
  const args = {
    pr: null,
    repo: null,
    dryRun: false,
    updateBranch: false,
    ledgerTask: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--pr") args.pr = argv[++i];
    else if (a === "--repo") args.repo = argv[++i];
    else if (a === "--ledger-task") args.ledgerTask = argv[++i];
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--update-branch") args.updateBranch = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!args.help && !args.pr) throw new Error("--pr is required");
  return args;
}

const HELP = `merge-pr.mjs --pr <n> [--repo o/r] [--dry-run] [--update-branch] [--ledger-task id]
Guards: open PR on main, no conflicts, quality-gate success, all checks
success, local-independent required checks success (Critical needs
security-review + independent-qa), current merge candidate includes main tip.
Exit: 0 merged/mergeable, 1 blocked, 2 pending, 3 error, 4 update-branch ran.`;

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`merge-pr: ${err.message}`);
    console.log(HELP);
    process.exit(3);
  }
  if (args.help) {
    console.log(HELP);
    process.exit(0);
  }

  try {
    const repo = resolveRepo(args.repo);
    const pr = ghJson([
      "pr",
      "view",
      String(args.pr),
      "--json",
      "state,baseRefName,headRefOid,headRefName,mergeable,mergeStateStatus,statusCheckRollup",
      "--repo",
      repo,
    ]);

    // Candidate checks are fetched below from the merge commit, never from
    // headRefOid's rollup (a head check does not attest to the merged tree).
    let checks = [];

    const repoInfo = ghJson(["api", `repos/${repo}`]);
    const repoSettings = {
      allowAutoMerge: repoInfo.allow_auto_merge === true,
      squashMergeAllowed: repoInfo.allow_squash_merge !== false,
      // A future implementation must verify server-enforced PR-only merges,
      // required checks and their trusted source before enabling this flag.
      verifiedBranchProtection: false,
    };

    // Fetch the PR head into a local pseudo-ref for independent classification,
    // and refresh origin/main so the base of the local diff is current.
    execFileSync(
      "git",
      [
        "fetch",
        "origin",
        `+refs/pull/${args.pr}/head:refs/ci/pr-${args.pr}-head`,
        "+refs/heads/main:refs/remotes/origin/main",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const headRef = `refs/ci/pr-${args.pr}-head`;
    const local = classifyLocally("origin/main", headRef);

    const currentMainSha = lsRemote("refs/heads/main");
    const mergeSha = lsRemote(`refs/pull/${args.pr}/merge`);

    let mergeRun = null;
    if (mergeSha) {
      const runs = ghJson([
        "run",
        "list",
        "--workflow",
        "CI",
        "--limit",
        "30",
        "--json",
        "headSha,status,conclusion,databaseId",
        "--repo",
        repo,
      ]);
      const run = (runs ?? []).find((r) => r.headSha === mergeSha);
      if (run && run.conclusion === "success") {
        const payload = ghJson([
          "api",
          `repos/${repo}/commits/${mergeSha}/check-runs?per_page=100`,
        ]);
        if (payload.total_count > 100)
          throw new Error(
            "more than 100 candidate checks; cannot verify complete evidence",
          );
        checks = (payload.check_runs ?? []).map((c) => ({
          name: c.name,
          status: c.status,
          conclusion: c.conclusion,
        }));
        const commit = ghJson(["api", `repos/${repo}/commits/${mergeSha}`]);
        mergeRun = {
          headSha: mergeSha,
          parents: (commit.parents ?? []).map((p) => p.sha),
        };
      } else if (run && run.status !== "completed") {
        console.error(
          "merge-pr: CI is still running for the current merge candidate — wait, then re-run.",
        );
        process.exit(2);
      }
    }

    const decision = evaluateMergeDecision({
      pr,
      checks,
      local,
      repoSettings,
      mergeRun,
      currentMainSha,
    });
    const report = {
      ...decision,
      pr: args.pr,
      repo,
      checkedAt: new Date().toISOString(),
      requiredLocalGates: local?.gates
        ? Object.entries(local.gates)
            .filter(([, v]) => v)
            .map(([k]) => GATE_TO_JOB[k])
        : [],
    };
    console.log(JSON.stringify(report, null, 2));

    if (!decision.ok) {
      const pending = decision.reasons.some(
        (r) => r.guard === "checks-pending",
      );
      const needsUpdate = decision.reasons.some(
        (r) =>
          r.guard === "stale-base" || r.guard === "no-ci-for-merge-candidate",
      );
      if (needsUpdate && args.updateBranch && !args.dryRun) {
        try {
          ghRun(["pr", "update-branch", String(args.pr), "--repo", repo]);
          console.error(
            "merge-pr: update-branch triggered — wait for CI to rerun, then re-run merge-pr.",
          );
          process.exit(4);
        } catch (err) {
          console.error(`merge-pr: update-branch failed: ${err.message}`);
          process.exit(1);
        }
      }
      process.exit(pending ? 2 : 1);
    }

    if (args.dryRun) {
      console.error(
        `merge-pr: dry-run — all guards pass; would ${decision.action}.`,
      );
      process.exit(0);
    }

    const mergeArgs =
      decision.action === "auto-merge"
        ? [
            "pr",
            "merge",
            String(args.pr),
            "--squash",
            "--auto",
            "--match-head-commit",
            pr.headRefOid,
            "--repo",
            repo,
          ]
        : [
            "pr",
            "merge",
            String(args.pr),
            "--squash",
            "--match-head-commit",
            pr.headRefOid,
            "--delete-branch",
            "--repo",
            repo,
          ];

    // A moving main changes the merge candidate even if the PR head is stable.
    if (
      lsRemote("refs/heads/main") !== currentMainSha ||
      lsRemote(`refs/pull/${args.pr}/merge`) !== mergeSha
    ) {
      throw new Error(
        "main or merge candidate moved after verification; refuse merge",
      );
    }
    ghRun(mergeArgs);

    if (args.ledgerTask) {
      try {
        recordTask(args.ledgerTask, {
          commitSha: pr.headRefOid,
          autoMergeStatus:
            decision.action === "auto-merge"
              ? "auto-merge-enabled"
              : "merged-via-api-after-verification",
          riskLevel: local.riskLevel,
          prNumber: args.pr,
          events: [
            {
              at: new Date().toISOString(),
              what: `merged PR #${args.pr} (${decision.action})`,
            },
          ],
        });
      } catch (err) {
        console.error(`merge-pr: ledger update failed: ${err.message}`);
      }
    }

    console.error(
      `merge-pr: PR #${args.pr} ${decision.action === "auto-merge" ? "auto-merge enabled" : "merged (squash)"}.`,
    );
    process.exit(0);
  } catch (err) {
    console.error(`merge-pr: error: ${err.message}`);
    process.exit(3);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
