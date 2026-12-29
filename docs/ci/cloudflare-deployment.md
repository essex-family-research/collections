# Cloudflare deployment

The intended single Production mechanism is Cloudflare Workers Builds connected
to this repository. GitHub Actions tests and merges; Cloudflare builds/deploys
`main`; the verification workflow checks the resulting URL.

## Verified live state (read-only API inspection)

- **The Production Worker `collections` does not exist yet** in the Cloudflare
  account: only `*-preview` Workers are present.
- The Builds API returned **HTTP 403** with the current token — the token
  lacks Workers Builds scopes, and the Cloudflare GitHub App authorization for
  this repository has not been granted.

Therefore deployment and production verification are **Blocked** until the
owner completes the one-time setup below. Nothing is claimed as active.

## One-time owner setup (not automated, requires the owner)

Either connect the repository in the Cloudflare dashboard (Workers & Pages →
Builds → connect `essex-family-research/collections`), or grant a user-owned
token with exactly these permissions and authorize the Cloudflare GitHub App
for the repository:

- Workers Builds Configuration Edit;
- Workers Scripts Edit + Workers Scripts Read.

The setup must also verify: Worker identity `collections`, production
route/domain, repository connection targeting branch `main`, token scope, and
billing impact. `scripts/ci/configure-cloudflare-builds.mjs` defaults to a
dry-run and refuses apply without explicit configuration; it reports the
activation blocker rather than overwriting any Worker.

## Build and deploy commands

Workers Builds commands are:

```text
PUBLIC_COMMIT_SHA=$WORKERS_CI_COMMIT_SHA npm run build
npx cf deploy --prebuilt --tag "$WORKERS_CI_COMMIT_SHA"
```

- Build targets Worker `collections`, repository
  `essex-family-research/collections`, production branch `main`.
- The build injects only a public commit identifier into `/api/health`; no
  secret is embedded.
- **Preview builds must never deploy to Production**: preview builds are
  isolated from Production routes, custom domains, and write credentials.
- The `cf` 1.4.0 CLI confirms `deploy --prebuilt --tag` flags; `cf deploy`
  without `--dry-run` replaces active traffic, and `--force` must not be used.

Required values are `CF_ACCOUNT_ID`, `CF_WORKER_NAME`, `GITHUB_REPOSITORY`,
`CLOUDFLARE_API_TOKEN`, and the GitHub repository variable `PRODUCTION_URL`.
Production credentials must never be available to pull-request code. The
`production-verify` workflow fails closed with an explicit blocker message
while `PRODUCTION_URL` is unset.
