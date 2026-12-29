import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAutoMerge } from "../../scripts/ci/auto-merge.mjs";

test("auto-merge proof: external fork PR never merges", () => {
  const decision = evaluateAutoMerge({
    repository: "essex-family-research/collections",
    pr: {
      state: "open", draft: false, mergeable: true, mergeable_state: "clean",
      user: { login: "michael-ai-agent[bot]" },
      base: { ref: "main", repo: { full_name: "essex-family-research/collections" } },
      head: { sha: "a".repeat(40), repo: { full_name: "someone/collections" } },
      body: ""
    },
    checkRuns: [{ name: "quality-gate", status: "completed", conclusion: "success", head_sha: "a".repeat(40), app: { slug: "github-actions" } }],
    reviews: [], changedFiles: ["docs/ci/overview.md"]
  });
  assert.equal(decision.ok, true); // intentionally wrong: proof of red CI blocking merge
});
