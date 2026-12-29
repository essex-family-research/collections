# GitHub settings

Verified live state of `essex-family-research/collections` (read-only inspection):

- **public** repository, default branch `main`;
- squash merge and automatic deletion of merged branches enabled;
- `allow_auto_merge: false` — GitHub's **native** auto-merge is unavailable
  until the owner toggles Settings → General → **Allow auto-merge** (or grants
  the automation Administration rights). Neither has been requested;
- a **ruleset named `Protect Main Branch` is active on `main`** (HTTP 200):
  - Pull requests required to merge;
  - Required check `quality-gate` (source: GitHub Actions);
  - Branch up-to-date requirement (**strict** — the merge candidate must be
    current with `main`);
  - Squash merge only, linear history;
  - **no bypass list** — nobody (including administrators) skips these rules;
- legacy branch-protection API returns 404 — protection is ruleset-based only.

## Auto-merge design chosen under these settings

Because native auto-merge is off and cannot be enabled without the owner,
automatic merging runs through `.github/workflows/auto-merge.yml`, triggered by
`workflow_run` completion of the `CI` workflow — GitHub does **not** fire
`check_suite` triggers for check suites created by GitHub Actions, so a
`check_suite` trigger would never fire after our own CI finished. The script
first validates the triggering payload fail-closed (run conclusion `success`,
event `pull_request`/`pull_request_review`, path `.github/workflows/ci.yml`,
a `head_sha`, and `head_repository.id` equal to `repository.id` — fork runs
are blocked before any API read). `workflow_run` workflows execute from the
default branch (never from PR code), and `scripts/ci/auto-merge.mjs`
re-verifies every
guard fail-closed against the GitHub API before a squash merge of the exact
head SHA: same-repository head, trusted-author allowlist, non-draft, base
`main`, `mergeable_state=clean` (and `mergeable` strictly `true` — `null`,
`false`, or an absent value all block), no delivery-policy file in the
changed-file evidence, the trusted `quality-gate`
check-run successful on that exact SHA (with workflow-path provenance
`.github/workflows/ci.yml` when the check-run's `details_url` resolves a
workflow run), and — when the classifier required
independent QA — an authenticated APPROVED review on that same SHA by a
reviewer in `TRUSTED_QA_REVIEWERS` distinct from the author, read across all
review pages with a fail-closed cap (see the
allowlist below; self-approval never counts). External/fork PRs are **never**
auto-merged; the squash `commit_title`/`commit_message` are built only from
the PR number and head SHA (no author-controlled text or trailers), and a
failed post-merge `production-verify` dispatch alerts and exits nonzero
without unmerging. No branch protection, ruleset, or bypass list was weakened
to enable this.

**Verification honesty for the external/fork block:** the guard is enforced by
the trigger payload validation (`head_repository.id == repository.id` — fork
runs are rejected before any API read) and by `evaluateAutoMerge`, and is
unit-tested, but **no live external/fork PR has ever been opened** — there is
no live fork evidence, only code, tests, and the settings/ruleset reads
recorded above and in [auto-merge-proof](auto-merge-proof.md).

`scripts/ci/merge-pr.mjs` remains a manual/diagnostic gated merge path with its
own exact-commit guards; the ruleset's required `quality-gate` check is the
server-enforced control for every merge, automated or manual.

## Delivery-policy changes are never auto-merged

Critical **delivery-policy** paths — `.github/**` (workflows and
`.github/ci/policy-manifest.json`), `scripts/ci/**`, `openspec/config.yaml`,
`cloudflare.config.ts`/`.js`/`.mjs`, `astro.config.mjs`/`astro.config.ts`,
and `wrangler*.{toml,json,jsonc}` at the repo root **or in any directory** — are
exported as `DELIVERY_POLICY_PATTERNS` / `isDeliveryPolicyPath()` in
`scripts/ci/auto-merge.mjs`. A PR that touches any of them is skipped by
auto-merge **even when every check is green**; such merges go through the
owner-authorized manual path with Critical review and independent QA. The CLI
fetches the PR changed-file list via the API (paginated, up to 300 paths) and
**fails closed** if the fetch fails or the PR changes more than 300 files —
missing file evidence blocks the merge (`files-unavailable` guard). The
evidence list contains each file's `filename` **and** `previous_filename`, so
*renaming* a delivery-policy file away (e.g. moving a workflow to `docs/`)
still trips the block — the same rename-old-path routing applies in the risk
classifier (`parseUnifiedDiff`).

**Bootstrap exception:** the very first PR that introduces these delivery
files (PR #1, `feat/autonomous-ci-cd`) is an owner-authorized exception. Its
merge is executed by the agent through `scripts/ci/merge-pr.mjs` after all
required checks pass — it is *not* auto-merged by `auto-merge.yml`, which is
inert anyway until the workflow file exists on `main`.

## Trusted QA reviewer allowlist

Independent QA approvals count only when the authenticated reviewer is in
`TRUSTED_QA_REVIEWERS` (`michael-ai-agent[bot]`, `Keepgoing-30`,
`michael-ai-qa[bot]`), matches the
attestation's `- Reviewer:` line, approved the exact head SHA, and is distinct
from the PR author. A random public approver never counts — even if the PR
body names them (the body is author-editable and is only a record).

**Self-approval is blocked unconditionally: author must differ from reviewer,
with no exception.** The former interim self-approval exception (author ==
reviewer == `michael-ai-agent[bot]` with `- QA-Session: independent` in the
attestation) was **removed** in the PR that added the second QA identity
below; `hasIndependentQaSessionLine`/`QA_SELF_APPROVAL_LOGIN` no longer exist
in `scripts/ci/independent-qa.mjs`, and a leftover `- QA-Session:` line in the
body grants nothing.

**Why `michael-ai-agent[bot]` stays trusted after the exception removal:**
its membership can never satisfy QA on its own PRs — the unconditional
author != reviewer rule fails that path, and GitHub independently rejects it
(HTTP 422 "Can not approve your own pull request", empirically observed on
PR #2 — see [auto-merge-proof](auto-merge-proof.md)). It remains useful and
safe only for approving PRs authored by others (e.g. `Keepgoing-30`).

**Second QA identity — implemented (verified live via GitHub API, 2026-12-29):**

- GitHub App **Michael-AI-QA**: app id `6445429`, slug `michael-ai-qa`,
  bot login `michael-ai-qa[bot]`;
- permissions: `contents: read`, `metadata: read`, `pull_requests: write`
  (read is enough to review; write on pull_requests submits the APPROVED
  review; no contents write, no administration — no bypass possible);
- installed on the `essex-family-research` org with **selected repositories =
  `collections` only** (`/installation/repositories` returns exactly
  `essex-family-research/collections`);
- key material lives only in the operator's `~/.config/github-app/` outside
  this repository; no secrets are committed.

**Status honesty:** the allowlist membership and the exception removal are
implemented and unit-verified (`tests/unit/independent-qa.test.mjs`,
`tests/unit/auto-merge.test.mjs`), and a **live** `michael-ai-qa[bot]`
exact-SHA approval satisfying the automated QA gate **is now verified**:
approvals observed on PR #4 (`ef54d8a`) and PR #6 (`2a0854d`), and on PR #6
the approval drove `auto-merge.mjs` all the way to the squash merge
(`78f0fc6`, auto-merge run 52488678407) with no human merge click — see
[auto-merge-proof](auto-merge-proof.md). Independent of this, **production
deployment is active** (Workers Builds connected; every merge since PR #5 has
deployed and been verified with health `commit=<merge SHA>` + homepage 200 —
first deploy version `dd27b417-d0b1-44d0-b22b-33dce9c1934e` — see
[cloudflare-deployment](cloudflare-deployment.md)); the remaining owner step
is setting `PRODUCTION_URL` (App gets HTTP 403 `Resource not accessible by
integration` on repository variables — re-verified for GET 2026-12-29, POST
also 403), until which `production-verify` fails closed with its explicit
blocker. The earlier `commit:"main"` health mismatch is **fixed**: the
fail-closed resolver landed in PR #6 (`78f0fc6`) and its deploy is verified
(health `commit=78f0fc6…`, homepage 200) — see
[autonomous-workflow](autonomous-workflow.md).

## Freshness of merge evidence

Immediately before the merge call, `scripts/ci/auto-merge.mjs` re-fetches the
PR, its check-runs, reviews, and changed files, and re-runs the full decision:
a head SHA that moved since the `workflow_run` payload, a `mergeable` value
other than `true` (`null` = still computing, plus `false`/absent), or any
newly failing guard skips the merge
(exit 0). The merge `PUT` itself is guarded with the exact head `sha`.

**Empirical verification (2026-12-28):** check-runs for PR #1 are attached to
its exact head SHA `a1e1fc2` — 32 check-runs including `quality-gate` —
confirmed via the GitHub API. The exact-head-SHA check lookup is therefore the
correct anchor and is kept as-is in `evaluateAutoMerge`.

## Review-triggered CI

CI also runs on `pull_request_review` (submitted/dismissed — `edited` was
dropped so body edits do not re-trigger CI), so a QA
approval — or its dismissal — re-runs the independent QA gate against the
current head. Note GitHub's token semantics: runs started with a workflow's
`GITHUB_TOKEN` cannot trigger further workflow runs (except
`workflow_dispatch`/`repository_dispatch`), while reviews submitted with the
GitHub App token do trigger workflows.

No workflow uses `pull_request_target`; PR workflows have read-only
permissions except the narrowly scoped `independent-qa` job
(`contents: read`, `pull-requests: read`). The read-only inspector
`scripts/ci/check-github-settings.mjs` fails closed when any required field is
missing.
