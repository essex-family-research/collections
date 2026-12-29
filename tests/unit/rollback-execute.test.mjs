import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseDeploymentsList,
  evaluateDeploymentsEvidence,
  evaluateRollbackTarget,
  evaluateExecuteRequest,
  executeRollback,
  verifyRollbackHealth,
} from "../../scripts/ci/rollback.mjs";

const FAILED = "failed-sha-or-version";
const STABLE_ID = "stable-version-id";
const STABLE_SHA = "stable-sha";

const TARGET_OK = { verified: true, why: "ok" };

/** Newest-first deployments evidence: failed is active, stable exists below. */
const DEPLOYMENTS_OK = [
  { id: "dep-failed", versions: [{ version_id: FAILED }] },
  { id: "dep-stable", versions: [{ version_id: STABLE_ID }] },
];

const CREDS = {
  CF_ACCOUNT_ID: "acct",
  CLOUDFLARE_API_TOKEN: "token",
  CF_WORKER_NAME: "collections",
};

const READY_ENV = {
  ...CREDS,
  FAILURE_CONFIRMED: "true",
  DATABASE_COMPATIBLE: "true",
};

const READY_ARGS = {
  failedDeployment: FAILED,
  stableVersion: STABLE_ID,
  stableSha: STABLE_SHA,
};

function guards(result) {
  return result.reasons.map((r) => r.guard);
}

test("deployments evidence: failed ref is the newest deployment", () => {
  const evidence = evaluateDeploymentsEvidence(
    [{ id: "dep-2", versions: [{ version_id: FAILED }] }, { id: "dep-1" }],
    { failedRef: FAILED },
  );
  assert.equal(evidence.verified, true);
  assert.equal(evidence.newer, false);
});

test("deployments evidence: newer deployment blocks", () => {
  const evidence = evaluateDeploymentsEvidence(
    [
      { id: "dep-newer", versions: [{ version_id: "other-version" }] },
      { id: "dep-failed", versions: [{ version_id: FAILED }] },
    ],
    { failedRef: FAILED },
  );
  assert.equal(evidence.verified, true);
  assert.equal(evidence.newer, true);
  assert.match(evidence.why, /newer/);
});

test("deployments evidence fails closed when the list is missing, empty, or malformed", () => {
  for (const deployments of [null, undefined, "nope", [], {}]) {
    const evidence = evaluateDeploymentsEvidence(deployments, { failedRef: FAILED });
    assert.equal(evidence.verified, false, `input ${String(deployments)} must not verify`);
    assert.equal(evidence.newer, true);
  }
});

test("deployments evidence fails closed when the failed ref is not found", () => {
  const evidence = evaluateDeploymentsEvidence(
    [{ id: "dep-1", versions: [{ version_id: "something-else" }] }],
    { failedRef: FAILED },
  );
  assert.equal(evidence.verified, false);
  assert.match(evidence.why, /not found/);
});

test("deployments evidence fails closed without a failed ref", () => {
  const evidence = evaluateDeploymentsEvidence([{ id: "dep-1" }], { failedRef: null });
  assert.equal(evidence.verified, false);
});

// --- Live-verified Cloudflare API shapes -------------------------------------
// Exact response shapes captured from a live safe read of a since-deleted
// test Worker (shape only — a successful live --execute is pending retest):
//   deployments: {success: true, result: {deployments: [{id, versions:
//     [{version_id, percentage}]}]}}  — newest first
//   versions:    {success: true, result: {items: [{id, annotations:
//     {"workers/tag": "v1"}}]}}

const LIVE_FAILED_VERSION = "live-version-v2-failed";
const LIVE_STABLE_VERSION = "live-version-v1-stable";

const LIVE_DEPLOYMENTS_BODY = {
  success: true,
  result: {
    deployments: [
      {
        id: "deployment-v2",
        versions: [{ version_id: LIVE_FAILED_VERSION, percentage: 100 }],
      },
      {
        id: "deployment-v1",
        versions: [{ version_id: LIVE_STABLE_VERSION, percentage: 100 }],
      },
    ],
  },
};

const LIVE_VERSIONS_BODY = {
  success: true,
  result: {
    items: [{ id: LIVE_STABLE_VERSION, annotations: { "workers/tag": "v1" } }],
  },
};

test("parseDeploymentsList handles the live-verified deployments shape", () => {
  const list = parseDeploymentsList(LIVE_DEPLOYMENTS_BODY);
  assert.ok(Array.isArray(list));
  assert.equal(list.length, 2);
  assert.equal(list[0].versions[0].version_id, LIVE_FAILED_VERSION);
  assert.equal(list[1].versions[0].version_id, LIVE_STABLE_VERSION);
  // A bare result array (design-notes shape) is still accepted.
  assert.deepEqual(parseDeploymentsList({ success: true, result: [1, 2] }), [1, 2]);
});

test("parseDeploymentsList fails closed on anything outside the verified shape", () => {
  const rejected = [
    null,
    undefined,
    "nope",
    [],
    {},
    { success: true },
    { success: true, result: null },
    { success: true, result: "nope" },
    LIVE_VERSIONS_BODY, // versions-list shape is NOT deployments evidence
    { result: { deployments: "nope" } },
  ];
  for (const body of rejected) {
    assert.equal(
      parseDeploymentsList(body),
      null,
      `body ${JSON.stringify(body)} must not parse`,
    );
  }
});

test("deployments evidence with the live shape: failed active + older stable verifies", () => {
  const list = parseDeploymentsList(LIVE_DEPLOYMENTS_BODY);
  const evidence = evaluateDeploymentsEvidence(list, { failedRef: LIVE_FAILED_VERSION });
  assert.equal(evidence.verified, true);
  assert.equal(evidence.newer, false);
  const target = evaluateRollbackTarget(list, {
    failedRef: LIVE_FAILED_VERSION,
    stableVersionId: LIVE_STABLE_VERSION,
  });
  assert.equal(target.verified, true);
});

test("deployments evidence with the live shape: a deployment newer than the failed ref blocks", () => {
  const list = [
    {
      id: "deployment-v3",
      versions: [{ version_id: "live-version-v3-newer", percentage: 100 }],
    },
    ...LIVE_DEPLOYMENTS_BODY.result.deployments,
  ];
  const evidence = evaluateDeploymentsEvidence(list, { failedRef: LIVE_FAILED_VERSION });
  assert.equal(evidence.verified, true);
  assert.equal(evidence.newer, true);
  assert.match(evidence.why, /newer/);
  const target = evaluateRollbackTarget(list, {
    failedRef: LIVE_FAILED_VERSION,
    stableVersionId: LIVE_STABLE_VERSION,
  });
  assert.equal(target.verified, false);
});

test("deployments evidence fails closed on malformed entries", () => {
  for (const list of [
    [null, { id: "dep-1", versions: [{ version_id: FAILED }] }],
    ["junk"],
    [[{ version_id: FAILED }]],
  ]) {
    const evidence = evaluateDeploymentsEvidence(list, { failedRef: FAILED });
    assert.equal(evidence.verified, false, `list ${JSON.stringify(list)} must not verify`);
    assert.equal(evidence.newer, true);
  }
});

test("execute request blocked without credentials", () => {
  const result = evaluateExecuteRequest({
    env: { FAILURE_CONFIRMED: "true", DATABASE_COMPATIBLE: "true" },
    args: READY_ARGS,
    deploymentsEvidence: { verified: true, newer: false, why: "ok" },
    declaredWorker: "collections",
  });
  assert.equal(result.ok, false);
  assert.ok(guards(result).includes("missing-cf_account_id"));
  assert.ok(guards(result).includes("missing-cloudflare_api_token"));
  assert.ok(guards(result).includes("missing-cf_worker_name"));
});

test("execute request blocked on worker identity mismatch", () => {
  const result = evaluateExecuteRequest({
    env: { ...READY_ENV, CF_WORKER_NAME: "someone-elses-worker" },
    args: READY_ARGS,
    deploymentsEvidence: { verified: true, newer: false, why: "ok" },
    declaredWorker: "collections",
  });
  assert.equal(result.ok, false);
  assert.ok(guards(result).includes("worker-identity-mismatch"));
});

test("execute request fails closed when NO worker identity is declared", () => {
  // declaredWorker null/absent (missing or unparseable cloudflare.config.ts)
  // would make the identity-matching guard vacuous — --execute must block.
  for (const declaredWorker of [null, undefined, ""]) {
    const result = evaluateExecuteRequest({
      env: READY_ENV,
      args: READY_ARGS,
      deploymentsEvidence: { verified: true, newer: false, why: "ok" },
      rollbackTarget: TARGET_OK,
      declaredWorker,
    });
    assert.equal(result.ok, false, `declaredWorker=${String(declaredWorker)} must block`);
    assert.ok(guards(result).includes("worker-identity-undeclared"));
    const reason = result.reasons.find((r) => r.guard === "worker-identity-undeclared");
    assert.match(reason.why, /fail closed/);
  }
});

test("execute request with a declared identity is not blocked by the undeclared guard", () => {
  const result = evaluateExecuteRequest({
    env: READY_ENV,
    args: READY_ARGS,
    deploymentsEvidence: { verified: true, newer: false, why: "ok" },
    rollbackTarget: TARGET_OK,
    declaredWorker: "collections",
  });
  assert.equal(result.ok, true);
  assert.ok(!guards(result).includes("worker-identity-undeclared"));
});

test("execute request blocked without explicit inputs", () => {
  const result = evaluateExecuteRequest({
    env: READY_ENV,
    args: { failedDeployment: null, stableVersion: null, stableSha: null },
    deploymentsEvidence: { verified: true, newer: false, why: "ok" },
    declaredWorker: "collections",
  });
  assert.equal(result.ok, false);
  assert.ok(guards(result).includes("failed-deployment-required"));
  assert.ok(guards(result).includes("stable-version-required"));
});

test("execute request blocked for transient or unconfirmed failure", () => {
  const unconfirmed = evaluateExecuteRequest({
    env: { ...CREDS, DATABASE_COMPATIBLE: "true" },
    args: READY_ARGS,
    deploymentsEvidence: { verified: true, newer: false, why: "ok" },
    declaredWorker: "collections",
  });
  assert.equal(unconfirmed.ok, false);
  assert.ok(guards(unconfirmed).includes("failure-not-confirmed"));

  const transient = evaluateExecuteRequest({
    env: { ...READY_ENV, FAILURE_TRANSIENT: "true" },
    args: READY_ARGS,
    deploymentsEvidence: { verified: true, newer: false, why: "ok" },
    declaredWorker: "collections",
  });
  assert.equal(transient.ok, false);
  assert.ok(guards(transient).includes("transient-failure"));
});

test("execute request blocked without explicit database compatibility", () => {
  const result = evaluateExecuteRequest({
    env: { ...CREDS, FAILURE_CONFIRMED: "true" },
    args: READY_ARGS,
    deploymentsEvidence: { verified: true, newer: false, why: "ok" },
    declaredWorker: "collections",
  });
  assert.equal(result.ok, false);
  assert.ok(guards(result).includes("database-incompatible"));
});

test("execute request blocked when ordering is unverified or a newer deployment exists", () => {
  const unverified = evaluateExecuteRequest({
    env: READY_ENV,
    args: READY_ARGS,
    deploymentsEvidence: null,
    declaredWorker: "collections",
  });
  assert.equal(unverified.ok, false);
  assert.ok(guards(unverified).includes("ordering-unverified"));

  const newer = evaluateExecuteRequest({
    env: READY_ENV,
    args: READY_ARGS,
    deploymentsEvidence: { verified: true, newer: true, why: "newer deployment exists" },
    declaredWorker: "collections",
  });
  assert.equal(newer.ok, false);
  assert.ok(guards(newer).includes("newer-successful-deployment"));
});

test("execute request blocked by the rollback loop guard", () => {
  const result = evaluateExecuteRequest({
    env: { ...READY_ENV, ROLLBACK_HISTORY: FAILED },
    args: READY_ARGS,
    deploymentsEvidence: { verified: true, newer: false, why: "ok" },
    declaredWorker: "collections",
  });
  assert.equal(result.ok, false);
  assert.ok(guards(result).includes("decision-engine"));
});

test("execute request passes only with credentials, inputs, evidence, and guards", () => {
  const result = evaluateExecuteRequest({
    env: READY_ENV,
    args: READY_ARGS,
    deploymentsEvidence: { verified: true, newer: false, why: "ok" },
    rollbackTarget: TARGET_OK,
    declaredWorker: "collections",
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.reasons, []);
  assert.equal(result.decision.rollback, true);
  assert.equal(result.target.id, STABLE_ID);
});

// --- Rollback target evidence ----------------------------------------------

test("rollback target verified: active deployment is the failed ref and stable exists", () => {
  const target = evaluateRollbackTarget(DEPLOYMENTS_OK, {
    failedRef: FAILED,
    stableVersionId: STABLE_ID,
  });
  assert.equal(target.verified, true);
});

test("rollback target blocked when the stable version is absent from the evidence", () => {
  const target = evaluateRollbackTarget(
    [{ id: "dep-failed", versions: [{ version_id: FAILED }] }],
    { failedRef: FAILED, stableVersionId: STABLE_ID },
  );
  assert.equal(target.verified, false);
  assert.match(target.why, /stable version/);
});

test("rollback target blocked when a newer deployment is active", () => {
  const target = evaluateRollbackTarget(
    [
      { id: "dep-newer", versions: [{ version_id: "other" }] },
      { id: "dep-failed", versions: [{ version_id: FAILED }] },
      { id: "dep-stable", versions: [{ version_id: STABLE_ID }] },
    ],
    { failedRef: FAILED, stableVersionId: STABLE_ID },
  );
  assert.equal(target.verified, false);
  assert.match(target.why, /newer deployment/);
});

test("rollback target fails closed on missing inputs or empty evidence", () => {
  assert.equal(evaluateRollbackTarget(null, { failedRef: FAILED, stableVersionId: STABLE_ID }).verified, false);
  assert.equal(evaluateRollbackTarget([], { failedRef: FAILED, stableVersionId: STABLE_ID }).verified, false);
  assert.equal(evaluateRollbackTarget(DEPLOYMENTS_OK, { failedRef: null, stableVersionId: STABLE_ID }).verified, false);
  assert.equal(evaluateRollbackTarget(DEPLOYMENTS_OK, { failedRef: FAILED, stableVersionId: null }).verified, false);
  assert.equal(
    evaluateRollbackTarget(DEPLOYMENTS_OK, { failedRef: "missing", stableVersionId: STABLE_ID }).verified,
    false,
  );
});

test("execute request blocked without rollback-target evidence", () => {
  for (const target of [null, undefined, { verified: false, why: "stable missing" }]) {
    const result = evaluateExecuteRequest({
      env: READY_ENV,
      args: READY_ARGS,
      deploymentsEvidence: { verified: true, newer: false, why: "ok" },
      rollbackTarget: target,
      declaredWorker: "collections",
    });
    assert.equal(result.ok, false);
    assert.ok(guards(result).includes("target-unverified"));
  }
});

// --- Test-mode guard ---------------------------------------------------------

test("test mode allows a mismatched worker only when named *rollback-test*", () => {
  const allowed = evaluateExecuteRequest({
    env: {
      ...READY_ENV,
      CF_WORKER_NAME: "collections-rollback-test",
      ROLLBACK_TEST_MODE: "true",
    },
    args: READY_ARGS,
    deploymentsEvidence: { verified: true, newer: false, why: "ok" },
    rollbackTarget: TARGET_OK,
    declaredWorker: "collections",
  });
  assert.equal(allowed.ok, true);

  const badName = evaluateExecuteRequest({
    env: {
      ...READY_ENV,
      CF_WORKER_NAME: "someone-elses-worker",
      ROLLBACK_TEST_MODE: "true",
    },
    args: READY_ARGS,
    deploymentsEvidence: { verified: true, newer: false, why: "ok" },
    rollbackTarget: TARGET_OK,
    declaredWorker: "collections",
  });
  assert.equal(badName.ok, false);
  assert.ok(guards(badName).includes("worker-identity-mismatch"));
  assert.match(badName.reasons.find((r) => r.guard === "worker-identity-mismatch").why, /rollback-test/);

  const noFlag = evaluateExecuteRequest({
    env: { ...READY_ENV, CF_WORKER_NAME: "collections-rollback-test" },
    args: READY_ARGS,
    deploymentsEvidence: { verified: true, newer: false, why: "ok" },
    rollbackTarget: TARGET_OK,
    declaredWorker: "collections",
  });
  assert.equal(noFlag.ok, false);
  assert.ok(guards(noFlag).includes("worker-identity-mismatch"));
});

test("executeRollback without credentials blocks without any API call", async () => {
  const lines = [];
  let fetchCalled = false;
  const code = await executeRollback({
    env: {},
    args: { ...READY_ARGS },
    fetchFn: async () => {
      fetchCalled = true;
      throw new Error("must not be called");
    },
    stdout: (line) => lines.push(line),
  });
  assert.equal(code, 2);
  assert.equal(fetchCalled, false);
  const report = JSON.parse(lines.join("\n"));
  assert.equal(report.executed, false);
  assert.match(report.blocked, /CF_ACCOUNT_ID/);
});

test("executeRollback fails closed when the deployments list request fails", async () => {
  const lines = [];
  const code = await executeRollback({
    env: READY_ENV,
    args: { ...READY_ARGS },
    fetchFn: async () => ({ ok: false, status: 403, json: async () => ({}) }),
    stdout: (line) => lines.push(line),
  });
  assert.equal(code, 2);
  const report = JSON.parse(lines.join("\n"));
  assert.equal(report.executed, false);
  assert.match(report.why, /403/);
});

test("executeRollback never posts when a newer deployment is found", async () => {
  const lines = [];
  const calls = [];
  const code = await executeRollback({
    env: READY_ENV,
    args: { ...READY_ARGS },
    fetchFn: async (url, options = {}) => {
      calls.push({ url, method: options.method ?? "GET" });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: [
            { id: "dep-newer", versions: [{ version_id: "other" }] },
            { id: "dep-failed", versions: [{ version_id: FAILED }] },
          ],
        }),
      };
    },
    stdout: (line) => lines.push(line),
  });
  assert.equal(code, 2);
  assert.equal(calls.length, 1, "only the read-only list call should happen");
  assert.equal(calls[0].method, "GET");
  const report = JSON.parse(lines.join("\n"));
  assert.equal(report.executed, false);
});

test("executeRollback never posts when the stable target is absent from the evidence", async () => {
  const lines = [];
  const calls = [];
  const code = await executeRollback({
    env: READY_ENV,
    args: { ...READY_ARGS },
    fetchFn: async (url, options = {}) => {
      calls.push({ url, method: options.method ?? "GET" });
      if ((options.method ?? "GET") !== "GET") throw new Error("must not POST");
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: [{ id: "dep-failed", versions: [{ version_id: FAILED }] }],
        }),
      };
    },
    stdout: (line) => lines.push(line),
  });
  assert.equal(code, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  const report = JSON.parse(lines.join("\n"));
  assert.equal(report.executed, false);
  assert.ok(report.reasons.some((r) => r.guard === "target-unverified"));
});

test("executeRollback posts a 100% rollback only when everything verifies", async () => {
  const lines = [];
  const calls = [];
  const code = await executeRollback({
    env: READY_ENV,
    args: { ...READY_ARGS },
    fetchFn: async (url, options = {}) => {
      calls.push({ url, method: options.method ?? "GET", body: options.body });
      if ((options.method ?? "GET") === "GET") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: DEPLOYMENTS_OK }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: { id: "dep-rollback" } }),
      };
    },
    stdout: (line) => lines.push(line),
  });
  assert.equal(code, 0);
  assert.equal(calls.length, 2);
  const post = calls[1];
  assert.equal(post.method, "POST");
  const payload = JSON.parse(post.body);
  assert.deepEqual(payload, {
    strategy: "percentage",
    versions: [{ version_id: STABLE_ID, percentage: 100 }],
    annotations: { "workers/triggered_by": "rollback" },
  });
  const report = JSON.parse(lines.join("\n"));
  assert.equal(report.executed, true);
  assert.equal(report.ok, true);
  // PRODUCTION_URL unset → verification reported as skipped/unverified.
  assert.equal(report.verification.verified, null);
});

test("executeRollback parses the live deployments shape: failed active + older stable rolls back", async () => {
  const lines = [];
  const calls = [];
  const code = await executeRollback({
    env: READY_ENV,
    args: {
      failedDeployment: LIVE_FAILED_VERSION,
      stableVersion: LIVE_STABLE_VERSION,
      stableSha: "live-stable-sha",
    },
    fetchFn: async (url, options = {}) => {
      calls.push({ url, method: options.method ?? "GET", body: options.body });
      if ((options.method ?? "GET") === "GET") {
        return { ok: true, status: 200, json: async () => LIVE_DEPLOYMENTS_BODY };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: { id: "deployment-rollback" } }),
      };
    },
    stdout: (line) => lines.push(line),
  });
  assert.equal(code, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, "GET");
  const post = calls[1];
  assert.equal(post.method, "POST");
  assert.deepEqual(JSON.parse(post.body), {
    strategy: "percentage",
    versions: [{ version_id: LIVE_STABLE_VERSION, percentage: 100 }],
    annotations: { "workers/triggered_by": "rollback" },
  });
  const report = JSON.parse(lines.join("\n"));
  assert.equal(report.executed, true);
  assert.equal(report.ok, true);
  assert.equal(report.evidence.verified, true);
  assert.equal(report.evidence.newer, false);
  assert.equal(report.target.verified, true);
});

test("executeRollback fails closed on the versions-list shape (never as deployments evidence)", async () => {
  const lines = [];
  const calls = [];
  const code = await executeRollback({
    env: READY_ENV,
    args: {
      failedDeployment: LIVE_FAILED_VERSION,
      stableVersion: LIVE_STABLE_VERSION,
      stableSha: "live-stable-sha",
    },
    fetchFn: async (url, options = {}) => {
      calls.push({ url, method: options.method ?? "GET" });
      if ((options.method ?? "GET") !== "GET") throw new Error("must not POST");
      return { ok: true, status: 200, json: async () => LIVE_VERSIONS_BODY };
    },
    stdout: (line) => lines.push(line),
  });
  assert.equal(code, 2);
  assert.equal(calls.length, 1, "only the read-only list call should happen");
  const report = JSON.parse(lines.join("\n"));
  assert.equal(report.executed, false);
  assert.match(report.why, /shape not recognized/);
});

test("executeRollback never posts when a newer deployment is found in the live shape", async () => {
  const lines = [];
  const calls = [];
  const code = await executeRollback({
    env: READY_ENV,
    args: {
      failedDeployment: LIVE_FAILED_VERSION,
      stableVersion: LIVE_STABLE_VERSION,
      stableSha: "live-stable-sha",
    },
    fetchFn: async (url, options = {}) => {
      calls.push({ url, method: options.method ?? "GET" });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: {
            deployments: [
              {
                id: "deployment-v3",
                versions: [{ version_id: "live-version-v3-newer", percentage: 100 }],
              },
              ...LIVE_DEPLOYMENTS_BODY.result.deployments,
            ],
          },
        }),
      };
    },
    stdout: (line) => lines.push(line),
  });
  assert.equal(code, 2);
  assert.equal(calls.length, 1, "only the read-only list call should happen");
  assert.equal(calls[0].method, "GET");
  const report = JSON.parse(lines.join("\n"));
  assert.equal(report.executed, false);
  assert.ok(
    report.reasons.some((r) => r.guard === "newer-successful-deployment"),
    "a deployment newer than the failed ref must block",
  );
});

// --- Post-rollback health verification ---------------------------------------

/** Healthy /api/health body matching the verify-production.mjs contract. */
function healthBody(overrides = {}) {
  return {
    status: "ok",
    service: "collections",
    version: "0.0.1",
    commit: STABLE_SHA,
    ...overrides,
  };
}

function routingFetch({ healthCommit = STABLE_SHA, healthOk = true } = {}) {
  return async (url, options = {}) => {
    if (String(url).includes("/api/health")) {
      // requestJson reads response.text(), not .json().
      return {
        status: healthOk ? 200 : 503,
        text: async () =>
          JSON.stringify(
            healthBody({
              status: healthOk ? "ok" : "error",
              commit: healthCommit,
            }),
          ),
      };
    }
    if ((options.method ?? "GET") === "GET") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: DEPLOYMENTS_OK }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, result: { id: "dep-rollback" } }),
    };
  };
}

test("verifyRollbackHealth reports unverified when PRODUCTION_URL is unset", async () => {
  const result = await verifyRollbackHealth({ env: {}, stableSha: STABLE_SHA });
  assert.equal(result.verified, null);
  assert.match(result.why, /PRODUCTION_URL/);
});

test("verifyRollbackHealth polls until the stable commit is live", async () => {
  let calls = 0;
  const result = await verifyRollbackHealth({
    env: { PRODUCTION_URL: "https://prod.example/" },
    stableSha: STABLE_SHA,
    attempts: 3,
    intervalMs: 0,
    sleep: async () => {},
    fetchFn: async () => {
      calls += 1;
      return {
        status: 200,
        text: async () =>
          JSON.stringify(
            healthBody({ commit: calls < 2 ? "other-commit" : STABLE_SHA }),
          ),
      };
    },
  });
  assert.equal(result.verified, true);
  assert.equal(result.attempts, 2);
  assert.equal(calls, 2);
});

test("verifyRollbackHealth fails closed after bounded attempts", async () => {
  let calls = 0;
  const result = await verifyRollbackHealth({
    env: { PRODUCTION_URL: "https://prod.example" },
    stableSha: STABLE_SHA,
    attempts: 2,
    intervalMs: 0,
    sleep: async () => {},
    fetchFn: async () => {
      calls += 1;
      return {
        status: 200,
        text: async () => JSON.stringify(healthBody({ commit: "broken" })),
      };
    },
  });
  assert.equal(result.verified, false);
  assert.equal(calls, 2);
  assert.match(result.why, /never reported the stable commit/);
  assert.match(result.why, /commit mismatch/);
});

test("verifyRollbackHealth enforces the full validateHealth contract", async () => {
  const cases = [
    {
      label: "wrong service",
      body: healthBody({ service: "something-else" }),
      match: /service is not collections/,
    },
    {
      label: "missing version",
      body: { status: "ok", service: "collections", commit: STABLE_SHA },
      match: /version is missing/,
    },
    {
      label: "status not ok",
      body: healthBody({ status: "error" }),
      match: /status is not ok/,
    },
    {
      label: "correct commit but unhealthy body must NOT verify",
      body: { status: "error", service: "other", commit: STABLE_SHA },
      match: /status is not ok/,
    },
  ];
  for (const { label, body, match } of cases) {
    const result = await verifyRollbackHealth({
      env: { PRODUCTION_URL: "https://prod.example" },
      stableSha: STABLE_SHA,
      attempts: 1,
      sleep: async () => {},
      fetchFn: async () => ({ status: 200, text: async () => JSON.stringify(body) }),
    });
    assert.equal(result.verified, false, label);
    assert.match(result.why, match, label);
  }
});

test("verifyRollbackHealth fails closed on non-200 responses", async () => {
  const result = await verifyRollbackHealth({
    env: { PRODUCTION_URL: "https://prod.example" },
    stableSha: STABLE_SHA,
    attempts: 1,
    sleep: async () => {},
    fetchFn: async () => ({
      status: 503,
      text: async () => JSON.stringify(healthBody()),
    }),
  });
  assert.equal(result.verified, false);
  assert.match(result.why, /HTTP status is 503/);
});

test("verifyRollbackHealth never throws on fetch errors (bounded, fail closed)", async () => {
  const result = await verifyRollbackHealth({
    env: { PRODUCTION_URL: "https://prod.example" },
    stableSha: STABLE_SHA,
    attempts: 2,
    intervalMs: 0,
    sleep: async () => {},
    fetchFn: async () => {
      throw new Error("connection refused");
    },
  });
  assert.equal(result.verified, false);
  assert.match(result.why, /connection refused/);
});

test("executeRollback exits 1 when production never verifies the stable commit", async () => {
  const lines = [];
  const code = await executeRollback({
    env: { ...READY_ENV, PRODUCTION_URL: "https://prod.example" },
    args: { ...READY_ARGS },
    fetchFn: routingFetch({ healthCommit: "still-broken" }),
    health: { attempts: 2, intervalMs: 0, sleep: async () => {} },
    stdout: (line) => lines.push(line),
  });
  assert.equal(code, 1);
  const report = JSON.parse(lines.join("\n"));
  assert.equal(report.executed, true);
  assert.equal(report.ok, false);
  assert.equal(report.verification.verified, false);
  assert.match(report.why, /do NOT re-run rollback/);
});

test("executeRollback exits 0 when production verification observes the stable commit", async () => {
  const lines = [];
  const code = await executeRollback({
    env: { ...READY_ENV, PRODUCTION_URL: "https://prod.example" },
    args: { ...READY_ARGS },
    fetchFn: routingFetch({ healthCommit: STABLE_SHA }),
    health: { attempts: 2, intervalMs: 0, sleep: async () => {} },
    stdout: (line) => lines.push(line),
  });
  assert.equal(code, 0);
  const report = JSON.parse(lines.join("\n"));
  assert.equal(report.executed, true);
  assert.equal(report.ok, true);
  assert.equal(report.verification.verified, true);
});
