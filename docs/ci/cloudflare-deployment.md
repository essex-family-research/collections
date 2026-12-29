# Cloudflare deployment

The intended single Production mechanism is Cloudflare Workers Builds connected to this repository. GitHub Actions tests and merges; Cloudflare builds/deploys `main`; the verification workflow checks the resulting URL.

Workers Builds commands are:

```text
PUBLIC_COMMIT_SHA=$WORKERS_CI_COMMIT_SHA npm run build
npx cf deploy --prebuilt --tag "$WORKERS_CI_COMMIT_SHA"
```

The build must target Worker `collections`, repository `essex-family-research/collections`, and branch `main`. The build injects only a public commit identifier into `/api/health`; no secret is embedded.

The `cf` 1.4.0 CLI confirms `deploy --prebuilt --tag` flags; Workers Builds integration and its commit-SHA environment variable have not been verified live. `cf deploy` without `--dry-run` replaces active traffic, and `--force` must not be used. Required setup is intentionally not automated blindly. A maintainer with the correct Cloudflare account permissions must verify the Worker identity, production route/domain, repository connection, token scope, and billing impact. `scripts/ci/configure-cloudflare-builds.mjs` defaults to a dry-run and refuses apply without explicit configuration; it currently reports the activation blocker rather than overwriting an existing Worker.

Required values are `CF_ACCOUNT_ID`, `CF_WORKER_NAME`, `GITHUB_REPOSITORY`, `CLOUDFLARE_API_TOKEN`, and the GitHub variable `PRODUCTION_URL`. Production credentials must never be available to pull-request code. Until these are verified, deployment and production verification are **Blocked**.
