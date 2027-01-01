# Tasks

- [x] Replace independent QA job and old result check name in the PR workflow.
- [x] Add deterministic impact-based gates for documentation, styling, frontend, backend, database, dependencies, and unknown scope.
- [ ] Keep large classification matrices out of process environment variables while preserving exact diff validation.
- [x] Rename the result aggregator and add tests for NOT REQUIRED and unexpected skips.
- [x] Update CI overview, pipeline, settings, and agent instructions.
- [ ] Remove dormant independent-QA and custom-merger approval logic after Native Auto-Merge settings are verified.
- [ ] Configure `CI / tests-passed` as the protected required check without dropping current main protections.
- [ ] Verify native auto-merge, fork/draft/conflict/stale-head controls on GitHub.
- [ ] Run required regression gates on the exact PR head and record blocked database checks truthfully.
