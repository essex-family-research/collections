#!/usr/bin/env node
/**
 * Produces (and, only with explicit opt-in, applies) the Workers Builds plan.
 * This script never discovers or overwrites an existing Worker implicitly.
 */
import process from "node:process";

const REQUIRED = ["CF_ACCOUNT_ID", "CF_WORKER_NAME", "GITHUB_REPOSITORY"];
const BUILD_COMMAND = "PUBLIC_COMMIT_SHA=$WORKERS_CI_COMMIT_SHA npm run build";
const DEPLOY_COMMAND =
  'npx cf deploy --prebuilt --tag "$WORKERS_CI_COMMIT_SHA"';

export function configurationFromEnv(env = process.env) {
  return {
    accountId: env.CF_ACCOUNT_ID ?? "",
    workerName: env.CF_WORKER_NAME ?? "",
    repository: env.GITHUB_REPOSITORY ?? "",
    productionBranch: env.CF_PRODUCTION_BRANCH ?? "main",
    buildCommand: BUILD_COMMAND,
    deployCommand: DEPLOY_COMMAND,
  };
}

export function validateConfiguration(config, env = process.env) {
  const missing = REQUIRED.filter((key) => {
    const value =
      key === "CF_ACCOUNT_ID"
        ? config.accountId
        : key === "CF_WORKER_NAME"
          ? config.workerName
          : config.repository;
    return !value;
  });
  if (!env.CLOUDFLARE_API_TOKEN) missing.push("CLOUDFLARE_API_TOKEN");
  if (config.productionBranch !== "main")
    missing.push("production branch must be main");
  return missing;
}

export function planConfiguration(config) {
  return {
    mode: "workers-builds",
    worker: config.workerName,
    accountId: config.accountId || "unset",
    repository: config.repository || "unset",
    productionBranch: config.productionBranch,
    buildCommand: config.buildCommand,
    deployCommand: config.deployCommand,
    safeguards: [
      "Production receives only main",
      "Commit SHA is passed as PUBLIC_COMMIT_SHA and deployment tag",
      "No PR workflow receives production credentials",
      "Existing Worker identity must be verified before apply",
    ],
  };
}

function help() {
  console.log(
    "Usage: node scripts/ci/configure-cloudflare-builds.mjs [--dry-run] [--apply]",
  );
  console.log(
    "Default: --dry-run. --apply requires explicit credentials and CF_WORKERS_BUILDS_APPLY=true.",
  );
}

const args = new Set(process.argv.slice(2));
if (args.has("--help")) help();
else if (process.argv[1]?.endsWith("configure-cloudflare-builds.mjs")) {
  const config = configurationFromEnv();
  console.log(JSON.stringify(planConfiguration(config), null, 2));
  if (!args.has("--apply")) process.exit(0);
  const missing = validateConfiguration(config);
  if (missing.length) {
    console.error(
      `BLOCKED: cannot apply Workers Builds configuration: ${missing.join(", ")}`,
    );
    process.exit(2);
  }
  if (process.env.CF_WORKERS_BUILDS_APPLY !== "true") {
    console.error(
      "BLOCKED: set CF_WORKERS_BUILDS_APPLY=true only after verifying the Worker, repository, domain, and token scope.",
    );
    process.exit(2);
  }
  console.error(
    "BLOCKED: Workers Builds activation requires verified Cloudflare account capability and is intentionally not performed by this repository script.",
  );
  process.exit(2);
}

export { BUILD_COMMAND, DEPLOY_COMMAND };
