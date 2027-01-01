#!/usr/bin/env node

/** Enable GitHub Native Auto-Merge for a completed, trusted CI PR. */
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

export const TRUSTED_PR_AUTHORS = Object.freeze([
  "Keepgoing-30",
  "michael-ai-agent[bot]",
]);

const POLICY_PATHS = [
  /^\.github\//,
  /^scripts\/ci\//,
  /^openspec\/config\.ya?ml$/,
  /(^|\/)cloudflare\.config\.(?:ts|js|mjs)$/,
  /(^|\/)astro\.config\.(?:mjs|ts)$/,
  /(^|\/)wrangler[^/]*\.(?:toml|json|jsonc)$/,
];

export function decideEnrollment({ run, repo, pullRequest, changedFiles }) {
  const skip = (reason) => ({ eligible: false, reason });
  if (run?.name !== "CI" || run?.path !== ".github/workflows/ci.yml")
    return skip("not the protected CI workflow");
  if (run?.event !== "pull_request" || run?.conclusion !== "success")
    return skip("CI did not complete successfully for a pull request");
  if (!run?.head_sha || !repo?.id || run?.head_repository?.id !== repo.id)
    return skip("fork or unverifiable repository/head evidence");
  if (pullRequest?.state !== "open" || pullRequest?.draft)
    return skip("pull request is closed or draft");
  if (pullRequest?.base?.ref !== "main" || pullRequest?.head?.sha !== run.head_sha)
    return skip("base or head SHA does not match the completed CI run");
  if (pullRequest?.head?.repo?.full_name !== repo.full_name)
    return skip("fork pull request");
  if (!TRUSTED_PR_AUTHORS.some((author) => author.toLowerCase() ===
      String(pullRequest?.user?.login ?? "").toLowerCase()))
    return skip("PR author is not trusted for automatic enrollment");
  if (!Array.isArray(changedFiles) || changedFiles.length > 300)
    return skip("changed-file evidence is missing or exceeds the safe limit");
  const paths = changedFiles.flatMap((file) => [file.filename, file.previous_filename])
    .filter((value) => typeof value === "string");
  if (paths.some((path) => POLICY_PATHS.some((pattern) => pattern.test(path))))
    return skip("delivery-policy change requires owner enrollment");
  return { eligible: true, reason: "trusted PR, exact successful CI head, application scope" };
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  const token = process.env.GITHUB_TOKEN;
  if (!eventPath || !token) throw new Error("GITHUB_EVENT_PATH and GITHUB_TOKEN are required");
  const payload = JSON.parse(await readFile(eventPath, "utf8"));
  const run = payload.workflow_run;
  const repo = payload.repository;
  if (run?.event !== "pull_request" || run?.conclusion !== "success" ||
      run?.path !== ".github/workflows/ci.yml" || run?.name !== "CI" ||
      !run?.head_sha || run?.head_repository?.id !== repo?.id) {
    console.log("Native Auto-Merge enrollment skipped: untrusted or unsuccessful CI event.");
    return;
  }

  const api = `https://api.github.com/repos/${repo.full_name}`;
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "x-github-api-version": "2022-11-28",
  };
  const get = async (url) => {
    const response = await fetch(url, { headers });
    if (!response.ok) throw new Error(`GitHub API ${response.status} for ${url}`);
    return response.json();
  };
  const associated = await get(`${api}/commits/${run.head_sha}/pulls`);
  const candidates = associated.filter((pr) => pr.state === "open" &&
    pr.base?.ref === "main" && pr.head?.sha === run.head_sha);
  if (candidates.length !== 1) {
    console.log(`Native Auto-Merge enrollment skipped: expected one exact-head PR, found ${candidates.length}.`);
    return;
  }
  const pr = candidates[0];
  const changedFiles = [];
  for (let page = 1; page <= 4; page++) {
    const batch = await get(`${api}/pulls/${pr.number}/files?per_page=100&page=${page}`);
    changedFiles.push(...batch);
    if (batch.length < 100) break;
  }
  const decision = decideEnrollment({ run, repo, pullRequest: pr, changedFiles });
  if (!decision.eligible) {
    console.log(`Native Auto-Merge enrollment skipped: ${decision.reason}.`);
    return;
  }
  const result = spawnSync("gh", [
    "pr", "merge", String(pr.number), "--auto", "--squash",
    "--match-head-commit", run.head_sha, "--repo", repo.full_name,
  ], {
    encoding: "utf8",
    env: { ...process.env, GH_TOKEN: token },
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) throw new Error(`gh pr merge --auto failed (${result.status})`);
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  main().catch((error) => {
    console.error(`native-auto-merge-enrollment: ${error.message}`);
    process.exitCode = 1;
  });
}
