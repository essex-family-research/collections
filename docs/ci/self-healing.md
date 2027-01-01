# Self-healing runbook

Self-healing keeps one Pull Request and repairs the root cause; it never closes and recreates a PR, force-pushes, deletes assertions, disables a workflow, or lowers risk.

For a failed check, Muse records the attempt in `.muse/task-ledger.json`, collects bounded logs, classifies the failure as code/test/infrastructure/flaky, reproduces it locally where possible, applies a focused fix, reruns the selected gates, and pushes a new commit to the same branch.

At most five repair rounds are allowed per task. The sixth attempt is blocked and the PR remains unmerged. Retries are allowed only for evidence-backed infrastructure or flaky failures; a real regression must be fixed.

A merge is permitted only after the exact PR head has a successful `tests-passed`, a current merge candidate, no conflict, and all mandatory Critical evidence. The ledger is atomic, resumable, gitignored, and rejects secret-shaped fields. It stores evidence and statuses, never tokens or credentials.
