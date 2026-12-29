# Scheduled maintenance

`nightly.yml` calls the reusable CI workflow, which forces the Full CI Suite rather than using adaptive PR gates. It runs on a bounded nightly schedule and supports manual dispatch. At present the Critical rollback-readiness gate is blocked without verified Cloudflare credentials and version history, so a nightly run cannot be reported as a successful full suite until this is activated.

The weekly maintenance checklist is:

- run `npm audit --audit-level=high`;
- review dependency advisories and deprecated packages;
- verify the SVGO-related overrides remain necessary and compatible;
- inspect Sharp/WASM optional dependency warnings without deleting packages manually;
- review build time and bundle size;
- validate Astro, Cloudflare adapter, and `cf` compatibility;
- validate OpenSpec and policy integrity;
- review temporary exceptions and task-ledger blockers;
- tune schedule/cache retention only when reliability is preserved.

Major dependency upgrades require compatibility checks and their own OpenSpec change when behavior, security, or architecture changes. The scheduled workflow does not deploy Production; deployment remains the single Cloudflare Workers Builds mechanism.
