#!/usr/bin/env node
/**
 * Bounded CI watcher for Muse orchestration.
 *
 * GitHub Actions cannot call Muse (no verified integration exists), so Muse
 * polls. This script polls GitHub check runs for a commit / pull request with
 * a hard timeout and classifies the terminal state. No new services; it reuses
 * the existing `gh` CLI.
 *
 * Usage:
 *   node scripts/ci/wait-for-checks.mjs --pr <n> [--timeout 1800] [--interval 30]
 *   node scripts/ci/wait-for-checks.mjs --sha <full-sha> [--timeout 1800] [--interval 30]
 *
 * Exit codes: 0 = all checks completed successfully; 1 = completed with
 * failures; 2 = timed out while checks still pending; 3 = usage/API error.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OK_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);
const BAD_CONCLUSIONS = new Set([
  "failure",
  "cancelled",
  "timed_out",
  "action_required",
]);

/** Pure classification of a GitHub check-runs payload. */
export function classifyChecks(payload) {
  const runs = Array.isArray(payload?.check_runs) ? payload.check_runs : [];
  const checks = runs.map((run) => ({
    name: run.name,
    status: run.status,
    conclusion: run.conclusion ?? null,
    headSha: run.head_sha ?? null,
  }));
  const pending = checks.filter((c) => c.status !== "completed");
  const failed = checks.filter(
    (c) =>
      c.status === "completed" &&
      c.conclusion &&
      BAD_CONCLUSIONS.has(c.conclusion),
  );
  const succeeded = checks.filter(
    (c) =>
      c.status === "completed" &&
      c.conclusion &&
      OK_CONCLUSIONS.has(c.conclusion),
  );
  const unknown = checks.filter(
    (c) =>
      c.status === "completed" &&
      (!c.conclusion ||
        (!OK_CONCLUSIONS.has(c.conclusion) &&
          !BAD_CONCLUSIONS.has(c.conclusion))),
  );

  let state;
  if (pending.length > 0) state = "pending";
  else if (failed.length > 0 || unknown.length > 0) state = "failure";
  else state = "success";

  return {
    state,
    total: checks.length,
    pending,
    failed,
    succeeded,
    unknown,
    checks,
  };
}

function ghJson(args) {
  const out = execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(out);
}

function resolveRepo(repo) {
  if (repo) return repo;
  const out = execFileSync("gh", ["repo", "view", "--json", "nameWithOwner"], {
    encoding: "utf8",
  });
  return JSON.parse(out).nameWithOwner;
}

export function fetchChecks({ pr, sha, repo = null }) {
  if (pr) {
    const base = repo ? ["--repo", repo] : [];
    // statusCheckRollup carries check runs + commit status contexts.
    const prData = ghJson([
      "pr",
      "view",
      String(pr),
      "--json",
      "statusCheckRollup,headRefOid",
      ...base,
    ]);
    return {
      headSha: prData.headRefOid,
      payload: { check_runs: normalizeRollup(prData.statusCheckRollup) },
    };
  }
  const ownerRepo = resolveRepo(repo);
  const payload = ghJson([
    "api",
    `repos/${ownerRepo}/commits/${sha}/check-runs`,
  ]);
  return { headSha: sha, payload };
}

/** Map gh's statusCheckRollup items into a check-runs-like shape. */
export function normalizeRollup(rollup) {
  const list = Array.isArray(rollup) ? rollup : [];
  return list.map((item) => {
    if (item.conclusion !== undefined || item.status !== undefined) {
      // CheckRun-ish
      return {
        name: item.name ?? item.context ?? "unknown",
        status:
          item.status === undefined || item.status === "COMPLETED"
            ? "completed"
            : String(item.status).toLowerCase(),
        conclusion: item.conclusion
          ? String(item.conclusion).toLowerCase()
          : item.status === undefined
            ? null
            : null,
        head_sha: item.headSha ?? null,
      };
    }
    // StatusContext-ish: {context, state: SUCCESS|FAILURE|PENDING|ERROR}
    const state = String(item.state ?? "").toUpperCase();
    return {
      name: item.context ?? "unknown",
      status: state === "PENDING" ? "queued" : "completed",
      conclusion:
        state === "SUCCESS"
          ? "success"
          : state === "PENDING"
            ? null
            : "failure",
      head_sha: null,
    };
  });
}

function parseArgs(argv) {
  const args = { pr: null, sha: null, timeout: 1800, interval: 30, repo: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--pr") args.pr = argv[++i];
    else if (a === "--sha") args.sha = argv[++i];
    else if (a === "--timeout") args.timeout = Number(argv[++i]);
    else if (a === "--interval") args.interval = Number(argv[++i]);
    else if (a === "--repo") args.repo = argv[++i];
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!args.help && !args.pr && !args.sha)
    throw new Error("--pr or --sha is required");
  if (!Number.isFinite(args.timeout) || args.timeout <= 0)
    throw new Error("--timeout must be a positive number");
  if (!Number.isFinite(args.interval) || args.interval <= 0)
    throw new Error("--interval must be a positive number");
  return args;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`wait-for-checks: ${err.message}`);
    process.exit(3);
  }
  if (args.help) {
    console.log(
      "wait-for-checks.mjs (--pr <n> | --sha <sha>) [--timeout s] [--interval s] [--repo o/r]",
    );
    process.exit(0);
  }

  const deadline = Date.now() + args.timeout * 1000;
  let last = null;
  try {
    for (;;) {
      const { headSha, payload } = fetchChecks(args);
      last = classifyChecks(payload);
      last.headSha = headSha;
      if (last.state !== "pending") break;
      if (Date.now() >= deadline) {
        console.error(
          `wait-for-checks: timed out after ${args.timeout}s with ${last.pending.length} pending check(s)`,
        );
        console.log(JSON.stringify(last, null, 2));
        process.exit(2);
      }
      await sleep(args.interval * 1000);
    }
    console.log(JSON.stringify(last, null, 2));
    if (last.state === "success") {
      console.error(
        `wait-for-checks: ${last.succeeded.length} check(s) passed`,
      );
      process.exit(0);
    }
    console.error(
      `wait-for-checks: ${last.failed.length + last.unknown.length} check(s) failed: ${[...last.failed, ...last.unknown].map((c) => `${c.name}(${c.conclusion})`).join(", ")}`,
    );
    process.exit(1);
  } catch (err) {
    console.error(`wait-for-checks: error: ${err.message}`);
    if (last) console.log(JSON.stringify(last, null, 2));
    process.exit(3);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
