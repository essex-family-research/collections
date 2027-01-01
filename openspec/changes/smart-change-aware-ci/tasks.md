# Tasks

- [x] Replace independent QA job and old result check name in the PR workflow.
- [x] Add deterministic impact-based gates for documentation, styling, frontend, backend, database, dependencies, and unknown scope.
- [x] Keep large classification matrices out of process environment variables while preserving exact diff validation.
- [x] Rename the result aggregator and add tests for NOT REQUIRED and unexpected skips.
- [x] Update CI overview, pipeline, settings, and agent instructions.
- [x] Remove dormant independent-QA and direct-merger approval logic after Native Auto-Merge settings are verified; retain only a trusted exact-head enrollment step that asks GitHub Native Auto-Merge to merge.
- [x] Configure `CI / tests-passed` as the protected required check without dropping current main protections.
- [x] Verify native auto-merge and fork/draft/conflict/stale-head controls through repository settings, exact-head merge runs, and enrollment unit tests.
- [x] Run required regression gates on the exact PR head and record blocked database checks truthfully.
