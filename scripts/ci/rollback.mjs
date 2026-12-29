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
 * and any other invocation is blocked — unless --execute is passed together
 * with ALL of the following, each verified fail-closed:
 *   - env CF_ACCOUNT_ID + CLOUDFLARE_API_TOKEN + CF_WORKER_NAME (the Worker
 *     name must equal the identity declared in cloudflare.config.ts);
 *   - explicit inputs: --failed-deployment <sha/version>,
 *     --stable-version <version_id>, --stable-sha <sha>,
 *     FAILURE_CONFIRMED=true, FAILURE_TRANSIENT unset/false,
 *     DATABASE_COMPATIBLE=true;
 *   - ordering verified live: the failed deployment/version is found in
 *     GET /accounts/{id}/workers/scripts/{name}/deployments and no newer
 *     deployment exists (newer entries are treated as successful — fail
 *     closed), plus every decideRollback guard (including the loop guard
 *     via ROLLBACK_HISTORY);
 *   - target verified before POST: the stable version id exists in the
 *     deployments/versions evidence AND the current active (newest)
 *     deployment corresponds to the failed ref (evaluateRollbackTarget);
 *   - test-mode guard: when CF_WORKER_NAME differs from the Worker declared
 *     in cloudflare.config.ts, --execute additionally requires
 *     ROLLBACK_TEST_MODE=true and a worker name containing "rollback-test"
 *     (explicitly a non-production test Worker) — anything else blocks.
 * Only then does it POST a 100% percentage deployment of the stable version.
 * After a successful POST, when PRODUCTION_URL is set, /api/health is polled
 * with bounded attempts using the shared `requestJson`/`validateHealth`
 * contract from verify-production.mjs (HTTP 200, status ok, service
 * collections, present version) until `commit` equals the stable sha;
 * verification failure exits 1 with a clear message and NEVER re-runs the
 * rollback (loop guard). With PRODUCTION_URL unset the result is reported as
 * unverified.
 *
 * LIVE-VERIFIED SHAPE (shape only): the Cloudflare deployments list response
 * used below was captured from a live safe read of a since-deleted test
 * Worker — GET .../deployments returns {success: true, result: {deployments:
 * [{id, versions: [{version_id, percentage}]}]}} newest-first, and the
 * versions list returns {result: {items: [{id, annotations: {"workers/tag":
 * "v1"}}]}}. A successful live --execute has NOT yet been observed (pending
 * coordinator retest), so the default invocation stays --dry-run and
 * --execute still fails closed on any response shape outside the verified
 * contract. Never run --execute from PR CI (no production credentials there)
 * and never from an agent without an owner-approved incident.
 */
import process from "node:process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decideRollback, isDestructiveRollback } from "./rollback-engine.mjs";
import { requestJson, validateHealth } from "./verify-production.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

function help() {
  console.log(`Usage: node scripts/ci/rollback.mjs [--readiness | --dry-run |
    --execute --failed-deployment <sha> --stable-version <id> --stable-sha <sha>]

This command is fail-closed. It performs application-only rollback planning and never changes
Neon data, R2 content, credentials, or an unverified Worker.

--execute additionally requires CF_ACCOUNT_ID, CLOUDFLARE_API_TOKEN,
CF_WORKER_NAME, FAILURE_CONFIRMED=true, DATABASE_COMPATIBLE=true, a verified
deployments-list ordering with no newer deployment, verified rollback-target
evidence (stable version present in the deployments/versions list and the
active deployment equal to the failed ref), and passing decision-engine
guards. A CF_WORKER_NAME different from the Worker declared in
cloudflare.config.ts is only allowed with ROLLBACK_TEST_MODE=true and a
worker name containing "rollback-test" (non-production test only). After a
successful POST, PRODUCTION_URL (when set) is polled until /api/health
reports the stable commit; verification failure exits 1 and never re-runs
the rollback. The Cloudflare deployments list shape used by --execute is
live-verified (shape only; a successful live --execute is pending retest);
unexpected responses fail closed.`);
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

/** Whether a deployments-list entry carries the given id/version ref. */
function deploymentHasRef(deployment, ref) {
  if (!ref || typeof ref !== "string") return false;
  if (deployment?.id === ref || deployment?.version_id === ref) return true;
  return (
    Array.isArray(deployment?.versions) &&
    deployment.versions.some(
      (version) => version?.version_id === ref || version?.id === ref,
    )
  );
}

/**
 * Extract the deployments list from a GET .../deployments response body.
 *
 * Live-verified shape (safe read of a since-deleted test Worker):
 *   {success: true, result: {deployments: [{id, versions: [{version_id,
 *   percentage}]}]}}  — newest first.
 * A bare `result: [...]` array is also accepted (shape seen in design notes).
 * Anything else — including the versions-list shape
 * ({result: {items: [...]}}) and the raw envelope — returns null so callers
 * fail closed. Never returns the envelope itself as if it were the list.
 *
 * @param {unknown} body parsed response body
 * @returns {Array<unknown>|null} deployments list, or null when unrecognized
 */
export function parseDeploymentsList(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const result = body.result;
  if (Array.isArray(result)) return result;
  if (
    result !== null &&
    typeof result === "object" &&
    !Array.isArray(result) &&
    Array.isArray(result.deployments)
  ) {
    return result.deployments;
  }
  return null;
}

/**
 * Ordering evidence from the deployments list (live-verified shape:
 * newest-first entries of {id, versions: [{version_id, percentage}]}).
 *
 * Entries newer than the failed ref (i.e. before it in the newest-first
 * list) block; a failed ref that is still active with only older stable
 * deployments below it verifies. Anything it cannot verify — missing list,
 * malformed entries, failed ref absent — is reported as unverifiable →
 * callers fail closed.
 *
 * @param {unknown} deployments raw list (deployments array)
 * @param {{failedRef: string|null}} input
 * @returns {{verified: boolean, newer: boolean, why: string}}
 */
export function evaluateDeploymentsEvidence(deployments, { failedRef } = {}) {
  if (!failedRef) {
    return {
      verified: false,
      newer: true,
      why: "failed deployment/version reference is required to verify ordering",
    };
  }
  if (!Array.isArray(deployments) || deployments.length === 0) {
    return {
      verified: false,
      newer: true,
      why: "deployments list unavailable — cannot verify the absence of a newer successful deployment",
    };
  }
  if (
    deployments.some(
      (entry) =>
        entry === null || typeof entry !== "object" || Array.isArray(entry),
    )
  ) {
    return {
      verified: false,
      newer: true,
      why: "deployments list entries are malformed — cannot verify ordering (fail closed)",
    };
  }
  const index = deployments.findIndex((deployment) =>
    deploymentHasRef(deployment, failedRef),
  );
  if (index === -1) {
    return {
      verified: false,
      newer: true,
      why: `failed deployment/version "${failedRef}" not found in the deployments list — cannot verify ordering`,
    };
  }
  // Entries before the failed one are newer (newest-first). Any deployment
  // newer than the failed ref blocks — a newer deployment must not be
  // overwritten. The failed ref active (index 0) with older stable
  // deployments below it does NOT block.
  const newerCount = index;
  if (newerCount > 0) {
    return {
      verified: true,
      newer: true,
      why: `${newerCount} deployment(s) exist after the failed one — a newer deployment must not be overwritten`,
    };
  }
  return {
    verified: true,
    newer: false,
    why: "failed deployment is the most recent; no newer deployment exists",
  };
}

/**
 * Rollback-target evidence, verified before any POST (live-verified shape:
 * newest-first {id, versions: [{version_id, percentage}]} entries).
 *
 * Two facts must hold in the deployments/versions evidence:
 *  1. the current active (newest, index 0) deployment corresponds to the
 *     failed ref — i.e. nothing newer is live;
 *  2. the stable target version id actually exists in the evidence.
 *
 * @param {unknown} deployments raw list (deployments array)
 * @param {{failedRef: string|null, stableVersionId: string|null}} input
 * @returns {{verified: boolean, why: string}}
 */
export function evaluateRollbackTarget(
  deployments,
  { failedRef, stableVersionId } = {},
) {
  if (!Array.isArray(deployments) || deployments.length === 0) {
    return {
      verified: false,
      why: "deployments evidence unavailable — cannot verify the rollback target",
    };
  }
  if (!failedRef || !stableVersionId) {
    return {
      verified: false,
      why: "both the failed deployment reference and the stable version id are required to verify the rollback target",
    };
  }
  const failedIndex = deployments.findIndex((deployment) =>
    deploymentHasRef(deployment, failedRef),
  );
  if (failedIndex === -1) {
    return {
      verified: false,
      why: `failed deployment "${failedRef}" not found in the deployments evidence — cannot verify the active deployment`,
    };
  }
  if (failedIndex !== 0) {
    return {
      verified: false,
      why: `the current active deployment is not the failed ref — ${failedIndex} newer deployment(s) exist (fail closed)`,
    };
  }
  const stableFound = deployments.some((deployment) =>
    deploymentHasRef(deployment, stableVersionId),
  );
  if (!stableFound) {
    return {
      verified: false,
      why: `stable version "${stableVersionId}" not found in the deployments/versions evidence — cannot prove the rollback target exists`,
    };
  }
  return {
    verified: true,
    why: "active deployment is the failed ref and the stable target version exists in the evidence",
  };
}

/**
 * Fail-closed guard evaluation for --execute. Pure: no network, no mutation.
 * @param {{env?: Record<string,string|undefined>,
 *          args?: {failedDeployment?: string|null, stableVersion?: string|null,
 *                  stableSha?: string|null},
 *          deploymentsEvidence?: {verified: boolean, newer: boolean, why: string}|null,
 *          rollbackTarget?: {verified: boolean, why: string}|null,
 *          declaredWorker?: string|null}} input
 * @returns {{ok: boolean, mode: "execute", reasons: Array<{guard: string,
 *           why: string}>, decision, target, from}}
 *
 * Fail-closed identity rule: `declaredWorker` null/absent (no parseable
 * Worker identity in cloudflare.config.ts) pushes `worker-identity-undeclared`
 * — without a declared identity the mismatch guard would be vacuous, so
 * --execute must never proceed.
 */
export function evaluateExecuteRequest(input = {}) {
  const env = input.env ?? {};
  const args = input.args ?? {};
  const evidence = input.deploymentsEvidence ?? null;
  const reasons = [];

  // 1. Production credentials must be explicitly present.
  for (const key of ["CF_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "CF_WORKER_NAME"]) {
    if (!env[key]) {
      reasons.push({
        guard: `missing-${key.toLowerCase()}`,
        why: `env ${key} is required for --execute`,
      });
    }
  }
  // 1b. The declared Worker identity must exist before it can be verified.
  // A missing/unparseable cloudflare.config.ts (declaredWorker=null) means
  // there is NOTHING to check CF_WORKER_NAME against — proceeding would make
  // the identity-matching guard vacuous, so --execute fails closed.
  if (!input.declaredWorker) {
    reasons.push({
      guard: "worker-identity-undeclared",
      why: "no Worker identity is declared in cloudflare.config.ts (declaredWorker is null) — CF_WORKER_NAME cannot be verified against the declared identity (fail closed)",
    });
  } else if (
    env.CF_WORKER_NAME &&
    env.CF_WORKER_NAME !== input.declaredWorker
  ) {
    // Test-mode guard: a mismatched worker name is only acceptable when this
    // is an explicitly declared non-production rollback test.
    const testModeAllowed =
      env.ROLLBACK_TEST_MODE === "true" &&
      env.CF_WORKER_NAME.includes("rollback-test");
    if (!testModeAllowed) {
      reasons.push({
        guard: "worker-identity-mismatch",
        why:
          env.ROLLBACK_TEST_MODE === "true"
            ? `ROLLBACK_TEST_MODE=true but CF_WORKER_NAME "${env.CF_WORKER_NAME}" does not contain "rollback-test" — test mode only permits explicitly named non-production test Workers`
            : `config declares "${input.declaredWorker}" but CF_WORKER_NAME is "${env.CF_WORKER_NAME}" (a non-production test additionally requires ROLLBACK_TEST_MODE=true and a worker name containing "rollback-test")`,
      });
    }
  }

  // 2. Explicit rollback inputs.
  const failedDeployment = args.failedDeployment ?? null;
  const stableVersion =
    args.stableVersion && args.stableSha
      ? { id: args.stableVersion, sha: args.stableSha }
      : null;
  if (!failedDeployment) {
    reasons.push({
      guard: "failed-deployment-required",
      why: "--failed-deployment <sha/version> is required",
    });
  }
  if (!stableVersion) {
    reasons.push({
      guard: "stable-version-required",
      why: "--stable-version <id> and --stable-sha <sha> are required",
    });
  }

  // 3. Confirmed non-transient failure and explicit database compatibility.
  const confirmed = env.FAILURE_CONFIRMED === "true";
  const transient = env.FAILURE_TRANSIENT === "true";
  const databaseCompatible = env.DATABASE_COMPATIBLE === "true";
  if (!confirmed) {
    reasons.push({
      guard: "failure-not-confirmed",
      why: "FAILURE_CONFIRMED=true is required — only a confirmed failure may roll back",
    });
  }
  if (transient) {
    reasons.push({
      guard: "transient-failure",
      why: "FAILURE_TRANSIENT=true — transient failures are retried by bounded verification, not rolled back",
    });
  }
  if (!databaseCompatible) {
    reasons.push({
      guard: "database-incompatible",
      why: "DATABASE_COMPATIBLE=true is required — database compatibility must be explicitly confirmed",
    });
  }

  // 4. Live ordering evidence: verified and no newer deployment.
  const newerFromEnv = env.NEWER_SUCCESSFUL_DEPLOYMENT === "true";
  if (!evidence || evidence.verified !== true) {
    reasons.push({
      guard: "ordering-unverified",
      why: evidence?.why ?? "deployments-list ordering evidence is missing",
    });
  } else if (evidence.newer || newerFromEnv) {
    reasons.push({
      guard: "newer-successful-deployment",
      why: newerFromEnv
        ? "NEWER_SUCCESSFUL_DEPLOYMENT=true — a newer successful deployment must not be overwritten"
        : evidence.why,
    });
  }

  // 4b. Target evidence: stable version exists in the deployments/versions
  // list and the active deployment corresponds to the failed ref.
  const target = input.rollbackTarget ?? null;
  if (!target || target.verified !== true) {
    reasons.push({
      guard: "target-unverified",
      why:
        target?.why ??
        "rollback-target evidence (active deployment + stable version) is missing",
    });
  }

  // 5. Decision engine (defense in depth: loop guard, all guards rechecked).
  const rollbackHistory = env.ROLLBACK_HISTORY
    ? env.ROLLBACK_HISTORY.split(",").filter(Boolean)
    : [];
  const decision = decideRollback({
    deploymentSha: failedDeployment,
    stableVersion,
    failureEvidence: { confirmed, transient },
    newerSuccessfulDeployment: newerFromEnv || !evidence?.verified || evidence.newer === true,
    databaseCompatible,
    rollbackHistory,
  });
  if (decision.rollback !== true) {
    reasons.push({
      guard: "decision-engine",
      why: `${decision.reason}: ${decision.detail ?? ""}`.trim(),
    });
  }
  if (isDestructiveRollback(decision)) {
    reasons.push({
      guard: "destructive-rollback",
      why: "decision produced a destructive rollback — application-only rollback only",
    });
  }

  return {
    ok: reasons.length === 0,
    mode: "execute",
    reasons,
    decision,
    target: stableVersion,
    from: failedDeployment,
  };
}

function parseCliArgs(argv) {
  const args = {
    help: false,
    readiness: false,
    dryRun: false,
    execute: false,
    failedDeployment: null,
    stableVersion: null,
    stableSha: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--readiness") args.readiness = true;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--execute") args.execute = true;
    else if (a === "--failed-deployment") args.failedDeployment = argv[++i];
    else if (a === "--stable-version") args.stableVersion = argv[++i];
    else if (a === "--stable-sha") args.stableSha = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

/**
 * Post-rollback production verification (bounded, injectable).
 *
 * - PRODUCTION_URL unset → `{verified: null}` (reported as unverified, not a
 *   failure — but callers MUST surface it as unverified).
 * - Polls GET {PRODUCTION_URL}/api/health with the SAME contract as
 *   `verify-production.mjs`: shared `requestJson` (timeout-bounded fetch) and
 *   `validateHealth` (HTTP 200, `status:"ok"`, service `collections`, present
 *   `version`) plus the commit equality against the stable sha. A 200 with
 *   the right commit but the wrong service/status/version does NOT verify.
 * - Bounded attempts; never throws; `{verified: false}` after the last
 *   attempt. Failure must exit 1 — NEVER loop another rollback.
 */
export async function verifyRollbackHealth({
  env = process.env,
  stableSha,
  fetchFn = fetch,
  attempts = 12,
  intervalMs = 5_000,
  timeoutMs = 5_000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const raw = env.PRODUCTION_URL;
  if (!raw) {
    return {
      verified: null,
      why: "PRODUCTION_URL is not set — post-rollback health verification could not run and must be reported as unverified",
    };
  }
  if (typeof stableSha !== "string" || stableSha.length < 7) {
    return {
      verified: false,
      why: "stable sha unavailable — cannot verify the rollback target is live",
    };
  }
  const base = String(raw).replace(/\/$/, "");
  let last = "no attempts made";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const health = await requestJson(`${base}/api/health`, {
        fetchImpl: fetchFn,
        timeoutMs,
      });
      const check = validateHealth(health, { expectedCommit: stableSha });
      if (check.ok) {
        return {
          verified: true,
          attempts: attempt,
          why: `/api/health reports the stable commit ${stableSha} (service collections, status ok)`,
        };
      }
      last = `attempt ${attempt}/${attempts}: ${check.errors.join("; ")} (commit=${check.body?.commit ?? "unknown"}, expected ${stableSha})`;
    } catch (error) {
      last = `attempt ${attempt}/${attempts}: ${
        error?.name === "AbortError"
          ? "request timed out"
          : String(error?.message ?? error)
      }`;
    }
    if (attempt < attempts) await sleep(intervalMs);
  }
  return {
    verified: false,
    attempts,
    why: `production never reported the stable commit — ${last}`,
  };
}

/**
 * --execute: guard, verify ordering live, then POST a 100% deployment of the
 * stable version. Returns the process exit code; performs a live mutation
 * only when every guard passed.
 */
export async function executeRollback({
  env = process.env,
  argv = process.argv.slice(2),
  args = null,
  fetchFn = fetch,
  root = REPO_ROOT,
  stdout = (line) => console.log(line),
  health = {},
} = {}) {
  const parsed = args ?? parseCliArgs(argv);
  const declared = declaredWorkerName(root);

  // Credentials and explicit inputs must be present before any API call.
  const preliminary = evaluateExecuteRequest({
    env,
    args: parsed,
    deploymentsEvidence: null,
    declaredWorker: declared,
  });
  const credentialsPresent = ["CF_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "CF_WORKER_NAME"].every(
    (key) => Boolean(env[key]),
  );
  if (!credentialsPresent) {
    stdout(
      JSON.stringify(
        {
          mode: "execute",
          executed: false,
          ok: false,
          reasons: preliminary.reasons,
          blocked:
            "live rollback requires CF_ACCOUNT_ID + CLOUDFLARE_API_TOKEN + CF_WORKER_NAME (absent by design in PR CI)",
        },
        null,
        2,
      ),
    );
    return 2;
  }

  // Live ordering evidence from the deployments list (fail closed).
  const workerName = env.CF_WORKER_NAME;
  const url = `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/workers/scripts/${workerName}/deployments`;
  let deployments = null;
  try {
    const response = await fetchFn(url, {
      headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
    });
    if (!response.ok) {
      return blockExecute(
        stdout,
        `deployments list request failed: Cloudflare API returned HTTP ${response.status}`,
      );
    }
    const body = await response.json();
    // Live-verified response shape: {success, result: {deployments: [...]}}.
    if (body && body.success === false) {
      return blockExecute(
        stdout,
        `deployments list returned success=false: ${JSON.stringify(body.errors ?? []).slice(0, 300)}`,
      );
    }
    deployments = parseDeploymentsList(body);
    if (!deployments) {
      // Fail closed: never fall back to treating the envelope (or any other
      // unrecognized body, e.g. the versions-list shape) as the list itself.
      return blockExecute(
        stdout,
        `deployments list response shape not recognized — expected {success: true, result: {deployments: [...]}} (live-verified shape); failing closed on body: ${JSON.stringify(body)?.slice(0, 300) ?? String(body)}`,
      );
    }
  } catch (error) {
    return blockExecute(stdout, `deployments list request failed: ${error.message}`);
  }

  const evidence = evaluateDeploymentsEvidence(deployments, {
    failedRef: parsed.failedDeployment,
  });
  const target = evaluateRollbackTarget(deployments, {
    failedRef: parsed.failedDeployment,
    stableVersionId: parsed.stableVersion,
  });
  const evaluation = evaluateExecuteRequest({
    env,
    args: parsed,
    deploymentsEvidence: evidence,
    rollbackTarget: target,
    declaredWorker: declared,
  });
  if (!evaluation.ok) {
    stdout(
      JSON.stringify(
        { mode: "execute", executed: false, ok: false, evidence, ...evaluation },
        null,
        2,
      ),
    );
    return 2;
  }

  // Every guard passed: perform the application-only rollback deployment.
  const payload = {
    strategy: "percentage",
    versions: [{ version_id: evaluation.target.id, percentage: 100 }],
    annotations: { "workers/triggered_by": "rollback" },
  };
  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.success !== true) {
      return blockExecute(
        stdout,
        `rollback deployment request failed or was not confirmed: HTTP ${response.status} success=${body?.success} ${JSON.stringify(body?.errors ?? []).slice(0, 300)} (response shape is unverified — verify the live API contract before retrying)`,
        { evidence, target, evaluation },
      );
    }
    // Post-rollback verification: when PRODUCTION_URL is set, poll
    // /api/health until the stable commit is live (bounded, injectable).
    // Failure exits 1 and MUST NOT trigger another rollback (loop guard).
    const verification = await verifyRollbackHealth({
      env,
      stableSha: evaluation.target.sha,
      fetchFn,
      ...health,
    });
    if (verification.verified === false) {
      stdout(
        JSON.stringify(
          {
            mode: "execute",
            executed: true,
            ok: false,
            evidence,
            target,
            from: evaluation.from,
            to: evaluation.target,
            result: body?.result ?? null,
            verification,
            why: `rollback was submitted but production verification FAILED: ${verification.why} — do NOT re-run rollback (loop guard); investigate and run scripts/ci/verify-production.mjs`,
          },
          null,
          2,
        ),
      );
      return 1;
    }
    stdout(
      JSON.stringify(
        {
          mode: "execute",
          executed: true,
          ok: true,
          evidence,
          target,
          from: evaluation.from,
          to: evaluation.target,
          result: body?.result ?? null,
          verification,
          note: "application-only rollback deployment submitted; record the incident in the ledger",
        },
        null,
        2,
      ),
    );
    return 0;
  } catch (error) {
    return blockExecute(stdout, `rollback deployment request failed: ${error.message}`, {
      evidence,
      target,
      evaluation,
    });
  }
}

function blockExecute(stdout, why, extra = {}) {
  stdout(JSON.stringify({ mode: "execute", executed: false, ok: false, why, ...extra }, null, 2));
  return 2;
}

async function main() {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`rollback: ${error.message}`);
    help();
    process.exit(2);
  }
  if (args.help) help();
  else if (args.readiness) {
    const result = await readiness();
    console.log(JSON.stringify(result, null, 2));
    if (!result.ready) process.exit(2);
  } else if (args.execute) {
    process.exit(await executeRollback({ args }));
  } else if (args.dryRun || process.argv.length === 2) {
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
    console.error("BLOCKED: live rollback requires the explicit --execute path with credentials, explicit inputs, verified deployments ordering, and passing decision-engine guards (see --help).");
    process.exit(2);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
