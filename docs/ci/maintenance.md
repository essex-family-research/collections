# Scheduled maintenance

`nightly.yml` calls the reusable CI workflow, which forces the Full CI Suite rather than using adaptive PR gates. It runs on a bounded nightly schedule (cron `17 3 * * *`) and supports manual dispatch; the workflow file is on `main` but **no scheduled run has fired yet** (0 runs observed via the API on 2026-12-29). The Critical `rollback-readiness` gate is **no longer blocked**: it runs as a mechanism-level check in CI (declared Worker identity, runbook, decision guards, unit tests) and passed inside the full suite on PR #4's Critical CI run (2026-12-29, job `rollback-readiness` success); live-Worker verification inside it activates only when Cloudflare credentials are present, which never happens in PR workflows by design — so a nightly full-suite pass does not depend on Production credentials.

The weekly maintenance checklist is:

- run `npm audit --audit-level=high`;
- review dependency advisories and deprecated packages;
- verify the SVGO-related overrides remain necessary and compatible;
- verify the `ws` override stays at `8.23.4` or newer while
  `@cloudflare/vite-plugin` / `miniflare` still pin an affected version
  (removes four high-severity DoS advisories; remove the override once the
  upstream packages require a fixed `ws`);
- inspect Sharp/WASM optional dependency warnings without deleting packages manually;
- review build time and bundle size;
- validate Astro, Cloudflare adapter, and `cf` compatibility;
- validate OpenSpec and policy integrity;
- review temporary exceptions and task-ledger blockers;
- tune schedule/cache retention only when reliability is preserved.

Major dependency upgrades require compatibility checks and their own OpenSpec change when behavior, security, or architecture changes. The scheduled workflow does not deploy Production; deployment remains the single Cloudflare Workers Builds mechanism.
