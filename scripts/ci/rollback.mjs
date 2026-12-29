#!/usr/bin/env node
import process from "node:process";
import { decideRollback } from "./rollback-engine.mjs";

function help() {
  console.log(`Usage: node scripts/ci/rollback.mjs [--readiness | --dry-run]

This command is fail-closed. It performs application-only rollback planning and never changes
Neon data, R2 content, credentials, or an unverified Worker.`);
}

function readiness() {
  const configured = Boolean(process.env.CF_ACCOUNT_ID && process.env.CF_WORKER_NAME && process.env.CLOUDFLARE_API_TOKEN);
  return { ready: false, configured, reason: configured ? "live deployment identity still requires independent verification" : "Cloudflare credentials and Worker identity are not configured" };
}

if (process.argv.includes("--help")) help();
else if (process.argv.includes("--readiness")) {
  const result = readiness();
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
