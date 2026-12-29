#!/usr/bin/env node
/**
 * Guarded application-rollback CLI.
 *
 * Readiness has two modes:
 *  - mechanism (default in PR CI, where production credentials must never
 *    be present): verifies the declared Worker identity in
 *    cloudflare.config.ts, the rollback runbook, and every decision-engine
 *    guard. Passing means the rollback mechanism is ready to activate;
 *    live rollback itself stays blocked until credentials are verified in
 *    the production workflow.
 *  - live (CF_ACCOUNT_ID + CLOUDFLARE_API_TOKEN present): additionally
 *    verifies the Worker actually exists in that Cloudflare account via
 *    the API. Identity mismatch or API failure fails closed.
 *
 * Live rollback mutation is never performed here: --dry-run only plans,
 * and any other invocation is blocked.
 */
import process from "node:process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decideRollback, isDestructiveRollback } from "./rollback-engine.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

function help() {
  console.log(`Usage: node scripts/ci/rollback.mjs [--readiness | --dry-run]

This command is fail-closed. It performs application-only rollback planning and never changes
Neon data, R2 content, credentials, or an unverified Worker.`);
}

export function declaredWorkerName(root = REPO_ROOT) {
  const configPath = path.join(root, "cloudflare.config.ts");
  if (!existsSync(configPath)) return null;
  const match = /name:\s*["']([^"']+)["']/.exec(readFileSync(configPath, "utf8"));
  return match ? match[1] : null;
}

export function mechanismChecks(root = REPO_ROOT) {
  const eligible = {
    deploymentSha: "failed-sha",
    stableVersion: { id: "stable-version", sha: "stable-sha" },
    failureEvidence: { confirmed: true, transient: false },
    databaseCompatible: true,
  };
  return {
    workerIdentityDeclared: declaredWorkerName(root) !== null,
    runbookPresent: existsSync(path.join(root, "docs/ci/rollback.md")),
    eligibleDecision: decideRollback(eligible).rollback === true,
    transientBlocked:
      decideRollback({
        ...eligible,
        failureEvidence: { confirmed: false, transient: true },
      }).rollback === false,
    newerDeploymentProtected:
      decideRollback({ ...eligible, newerSuccessfulDeployment: true })
        .rollback === false,
    databaseIncompatibilityBlocked:
      decideRollback({ ...eligible, databaseCompatible: false }).rollback ===
      false,
    missingStableVersionBlocked:
      decideRollback({ ...eligible, stableVersion: null }).rollback === false,
    rollbackLoopPrevented:
      decideRollback({ ...eligible, rollbackHistory: ["failed-sha"] })
        .rollback === false,
    applicationOnly: isDestructiveRollback(decideRollback(eligible)) === false,
  };
}

export async function readiness({
  env = process.env,
  fetchFn = fetch,
  root = REPO_ROOT,
} = {}) {
  const declared = declaredWorkerName(root);
  const workerName = env.CF_WORKER_NAME ?? declared;
  const checks = mechanismChecks(root);
  const mechanismReady = Object.values(checks).every(Boolean);

  if (!declared || workerName !== declared) {
    return {
      ready: false,
      configured: false,
      mode: "mechanism",
      workerName,
      declaredWorkerName: declared,
      checks,
      reason: `Worker identity mismatch: config declares "${declared}" but readiness was asked for "${workerName}"`,
    };
  }
  if (!mechanismReady) {
    return {
      ready: false,
      configured: false,
      mode: "mechanism",
      workerName,
      checks,
      reason: "rollback mechanism checks failed",
    };
  }

  const configured = Boolean(env.CF_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN);
  if (!configured) {
    return {
      ready: true,
      configured: false,
      mode: "mechanism",
      workerName,
      checks,
      liveActivation:
        "blocked: Cloudflare credentials are not present (by design in PR CI); verify live Worker identity in the production workflow before enabling live rollback",
      reason:
        "rollback mechanism verified; live activation still requires credentialed identity verification outside PR CI",
    };
  }

  let response;
  try {
    response = await fetchFn(
      `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/workers/scripts/${workerName}`,
      { headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` } },
    );
  } catch (error) {
    return {
      ready: false,
      configured: true,
      mode: "live",
      workerName,
      checks,
      reason: `live Worker identity verification failed: ${error.message}`,
    };
  }
  if (!response.ok) {
    return {
      ready: false,
      configured: true,
      mode: "live",
      workerName,
      checks,
      reason: `live Worker identity verification failed: Cloudflare API returned HTTP ${response.status} for Worker "${workerName}"`,
    };
  }
  return {
    ready: true,
    configured: true,
    mode: "live",
    workerName,
    checks,
    reason: "rollback mechanism verified and live Worker identity confirmed",
  };
}

async function main() {
  if (process.argv.includes("--help")) help();
  else if (process.argv.includes("--readiness")) {
    const result = await readiness();
    console.log(JSON.stringify(result, null, 2));
    if (!result.ready) process.exit(2);
  } else if (process.argv.includes("--dry-run") || process.argv.length === 2) {
    const result = decideRollback({
      deploymentSha: process.env.FAILED_DEPLOYMENT_SHA,
      stableVersion: process.env.STABLE_VERSION_ID && process.env.STABLE_VERSION_SHA ? { id: process.env.STABLE_VERSION_ID, sha: process.env.STABLE_VERSION_SHA } : null,
      failureEvidence: { confirmed: process.env.FAILURE_CONFIRMED === "true", transient: process.env.FAILURE_TRANSIENT === "true" },
      newerSuccessfulDeployment: process.env.NEWER_SUCCESSFUL_DEPLOYMENT === "true",
      databaseCompatible: process.env.DATABASE_COMPATIBLE === "true",
      rollbackHistory: process.env.ROLLBACK_HISTORY ? process.env.ROLLBACK_HISTORY.split(",") : [],
    });
    console.log(JSON.stringify({ mode: "dry-run", ...result }, null, 2));
    if (!result.rollback) process.exit(2);
  } else {
    console.error("BLOCKED: live rollback is not enabled. Verify Cloudflare Workers versions/deployments support, Worker identity, token scope, and recovery runbook before activation.");
    process.exit(2);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
