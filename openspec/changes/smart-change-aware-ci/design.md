# Design

Change detection consumes the complete PR diff from base to head, with rename and deletion paths retained. Deterministic path and content rules produce impact flags; unknown scope expands to the full relevant suite. Risk labels do not request additional review.

The workflow retains a classifier, selectively runs test groups, and aggregates job results in `tests-passed`. Each required test must succeed. A test unrelated to the impact is `NOT REQUIRED`; absent required configuration or an unavailable classifier is `BLOCKED`; failed, cancelled, and unexpectedly skipped required jobs block merge. No test failure is converted to success.

Database unit coverage uses fixtures/mocks. Database integration runs only when backend/database impact requires it and must use disposable non-production data. `@neondatabase/serverless` transport-specific tests cannot be presumed compatible with generic PostgreSQL; no Neon credentials or paid resources are created by CI.

Native Auto-Merge requires repository settings: pull requests required, squash merge, exact required check `CI / tests-passed`, no direct or force pushes, and no fork auto-merge. Keep the existing custom workflow until Native Auto-Merge and the required check are verified. Production remains deployed by Cloudflare Workers Builds.
