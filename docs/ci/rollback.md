# Rollback and recovery

Rollback is application-only. It does not undo Neon schema/data changes, delete R2 objects, restore content, rotate credentials, or overwrite a newer deployment.

A rollback requires all of the following:

- a confirmed non-transient production failure;
- no newer successful deployment;
- an explicitly compatible database/content contract;
- a known stable previous Worker version;
- no prior rollback attempt for the failed deployment.

The pure decision engine (`scripts/ci/rollback-engine.mjs`) enforces these guards and prevents loops. `scripts/ci/rollback.mjs --readiness` verifies the mechanism in PR CI (declared Worker identity in `cloudflare.config.ts`, this runbook, and every decision guard) because production credentials must never be present in pull-request code; when `CF_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are present it additionally verifies the live Worker exists in that account via the Cloudflare API and fails closed on mismatch. Live Cloudflare version/deployment mutation is not enabled until the correct Worker, account, token scope, and supported CLI/API operation are independently verified in the production workflow.

A transient network failure is retried by bounded verification, not immediately rolled back. If rollback is unsafe, deployments remain blocked as far as available controls allow, the incident is recorded, and a repair PR is created. Production tests are non-destructive.
