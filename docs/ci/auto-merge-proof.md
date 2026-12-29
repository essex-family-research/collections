# Auto-merge proof (2026-12-28/29)

- PR #1 bootstrap merged to main at 1c7f846 after CI green (run 52470110299)
  and DeepSeek independent QA PASS on exact head c90434f.
- PR #2 red-CI proof: intentionally failing test, CI failure, merge attempt
  rejected by ruleset (required quality-gate failing). Fix push reran CI.
- PR #2 also proved GitHub blocks the App bot approving its own PR
  (422 "Can not approve your own pull request"), so code PRs authored by
  michael-ai-agent[bot] need a distinct QA identity (second GitHub App)
  before QA-required auto-merge can complete. PR #2 closed unmerged; its
  test will land with that identity in place.
- **Follow-up (2026-12-29):** that second identity now exists — the
  Michael-AI-QA GitHub App (app id 6445429, slug `michael-ai-qa`, bot login
  `michael-ai-qa[bot]`, installed on `collections` only) is in
  `TRUSTED_QA_REVIEWERS`, and the interim self-approval exception
  (`- QA-Session: independent`) was removed: author != reviewer is now
  unconditional (see `docs/ci/github-settings.md`). A live QA-bot approval
  exercising this path is still to be observed.
- This docs PR proves the workflow_run auto-merge path for a low-risk
  trusted-author same-repo PR with green quality-gate.
