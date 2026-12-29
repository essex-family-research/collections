# Autonomous workflow

A normal task follows one feature branch and one Pull Request:

`task → classify → implement → local gates → PR → CI → repair if needed → gated merge → deployment verification → report`.

The task ledger records the task ID, OpenSpec change, branch, risk, selected matrix, local results, PR URL, CI attempts, failure reasons, repair rounds, commit SHA, merge/deployment/verification/rollback status, blockers, and timestamps. It is stored at `.muse/task-ledger.json` and is safe to resume after an agent restart.

The agent must inspect the final diff, scan for secrets, run the classifier from the actual diff, and run all required local gates before opening the PR. It never direct-pushes main, force-pushes, bypasses checks, or treats unavailable infrastructure as success.

The repository is now public, but GitHub Auto-Merge remains disabled and `main` has no protection configured. `scripts/ci/merge-pr.mjs` refuses live merges until independently enforced protection and trusted required checks are verified. There is currently no safe automatic merge fallback.
