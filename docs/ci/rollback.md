# Rollback and recovery

Rollback is application-only. It does not undo Neon schema/data changes, delete R2 objects, restore content, rotate credentials, or overwrite a newer deployment.

A rollback requires all of the following:

- a confirmed non-transient production failure;
- no newer successful deployment;
- an explicitly compatible database/content contract;
- a known stable previous Worker version;
- no prior rollback attempt for the failed deployment.

The pure decision engine (`scripts/ci/rollback-engine.mjs`) enforces these guards and prevents loops. `scripts/ci/rollback.mjs --readiness` verifies the mechanism in PR CI (declared Worker identity in `cloudflare.config.ts`, this runbook, and every decision guard) because production credentials must never be present in pull-request code; when `CF_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are present it additionally verifies the live Worker exists in that account via the Cloudflare API and fails closed on mismatch.

Live rollback exists as a guarded `--execute` path and is **dry-run by default**. `--execute` mutates Cloudflare only when ALL of the following hold, each fail-closed and unit-tested (`tests/unit/rollback-execute.test.mjs`): `CF_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` + `CF_WORKER_NAME` present and matching the declared Worker; explicit inputs (`--failed-deployment`, `--stable-version`, `--stable-sha`, `FAILURE_CONFIRMED=true`, `DATABASE_COMPATIBLE=true`, transient flag unset); the failed deployment/version is found in the live deployments list with **no newer deployment** (unverifiable ordering blocks); **rollback-target evidence** — the stable version id exists in the deployments/versions list and the current active deployment corresponds to the failed ref (`evaluateRollbackTarget`); and every decision-engine guard passes (including the loop guard via `ROLLBACK_HISTORY`). Only then does it submit a 100% percentage deployment of the stable version (`workers/triggered_by: rollback`).

**Test-mode guard:** a `CF_WORKER_NAME` different from the Worker declared in `cloudflare.config.ts` blocks `--execute` unless `ROLLBACK_TEST_MODE=true` **and** the worker name contains `rollback-test` — the only way to run `--execute` against an explicitly named non-production test Worker without touching `collections`. Without both, the mismatch fails closed. If **no Worker identity is declared at all** (missing or unparseable `cloudflare.config.ts`), `--execute` also fails closed with `worker-identity-undeclared` — with nothing to verify the requested name against, the mismatch guard would be vacuous.

**Post-rollback verification:** after a successful POST, when the `PRODUCTION_URL` environment variable is set, `/api/health` is polled with bounded attempts until the full production-health contract passes — HTTP 200, `status:"ok"`, service `collections`, a present `version`, and `commit` equal to the stable sha. The poll reuses the shared `requestJson`/`validateHealth` helpers from `scripts/ci/verify-production.mjs` (timeout-bounded fetch, injectable, unit-tested), so a 200 with the right commit but the wrong service or an unhealthy body does **not** verify. If verification never observes the stable commit, the command **exits 1 with a clear message and never re-runs the rollback** (loop guard) — investigate and run `scripts/ci/verify-production.mjs` instead. With `PRODUCTION_URL` unset the result is reported as unverified (`verified: null`).

**API shape (live-verified, shape only):** the Cloudflare request/response shapes used by `--execute` were captured from a live safe read of a since-deleted test Worker: `GET /accounts/{id}/workers/scripts/{name}/deployments` returns `{success: true, result: {deployments: [{id, versions: [{version_id, percentage}]}]}}` **newest first**, and the versions list returns `{result: {items: [{id, annotations: {"workers/tag": "v1"}}]}}`. A successful live `--execute` has **not** yet been observed — it is pending a coordinator retest — so `--execute` still fails closed on any response shape outside this verified contract (including treating the raw envelope as a deployments list). Never run `--execute` from PR CI or without an owner-approved incident. After any rollback, re-run `scripts/ci/verify-production.mjs` and record the incident in the ledger.

A transient network failure is retried by bounded verification, not immediately rolled back. If rollback is unsafe, deployments remain blocked as far as available controls allow, the incident is recorded, and a repair PR is created. Production tests are non-destructive.
