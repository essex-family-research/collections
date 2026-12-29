#!/usr/bin/env node
/**
 * Fail-closed auto-merge decision + CLI.
 *
 * The repository has allow_auto_merge=false, so GitHub's native auto-merge is
 * unavailable; .github/workflows/auto-merge.yml runs this script on the
 * workflow_run/completed event of the CI workflow. check_suite CANNOT be
 * used: GitHub does not fire check_suite trigger events for check suites
 * created by GitHub Actions runs, so a check_suite-triggered workflow would
 * never run after this repository's own CI (the only suite that matters)
 * finished. workflow_run triggers execute the DEFAULT BRANCH's workflow file
 * and never pull-request code — every decision here is derived from GitHub
 * API state (PR metadata, check runs, reviews) read over the API.
 *
 * Pure trigger validation: evaluateWorkflowRunTrigger(payload) requires the
 * workflow_run object with conclusion `success`, event in {pull_request,
 * pull_request_review}, path `.github/workflows/ci.yml`, a non-empty
 * head_sha, and head_repository.id === repository.id (fork runs block even
 * before any API evidence is read).
 *
 * Pure decision: evaluateAutoMerge(input). All guards fail closed:
 *   1. PR is open, non-draft, and targets main.
 *   2. Head repo full_name === repository — external/fork PRs NEVER
 *      auto-merge (the trusted-author allowlist below cannot cover them).
 *   3. Author login is in TRUSTED_AUTHORS (case-insensitive).
 *   3b. Delivery-policy block: input.changedFiles (array of paths) must be
 *      present (missing/unverifiable evidence fails closed) and must not
 *      contain any DELIVERY_POLICY_PATTERNS match. Critical delivery-policy
 *      changes (.github/**, scripts/ci/**, openspec/config.yaml,
 *      cloudflare.config.ts/js/mjs, astro.config.mjs/ts, wrangler*.{toml,json,
 *      jsonc} in any directory, policy manifest) are NEVER auto-merged — even
 *      all-green — and require the owner/manual path. The evidence list
 *      includes each file's `previous_filename`, so RENAMING a policy file
 *      away still blocks. The bootstrap PR that introduces these very files
 *      is the documented owner-authorized exception, executed by the agent,
 *      not by this workflow.
 *   4. The exact head SHA carries a `quality-gate` check-run from the trusted
 *      GitHub Actions app (slug `github-actions` or app id 15368), completed
 *      with conclusion success, and (when API data is available) belonging to
 *      a workflow run whose path is `.github/workflows/ci.yml`
 *      (gateWorkflowPath, resolved from the check-run details_url →
 *      actions/runs/{id}). When details_url carries no run id, the app
 *      allowlist + exact success + latest-id rules remain the enforced
 *      minimum. (Empirically verified 2026-12-28: check-runs for PR #1 are
 *      attached to head SHA a1e1fc2 — 32 check-runs including quality-gate —
 *      so the exact-head-SHA lookup is the correct anchor.)
 *   5. Independent QA:
 *        - an `independent-qa` check-run present on the head SHA must be
 *          success (or skipped when not required);
 *        - absent + qaRequired=false → QA was not part of the matrix, OK;
 *        - absent + qaRequired=true → block;
 *        - when qaRequired, additionally require the latest decisive review
 *          per reviewer to be APPROVED on the exact head SHA by a reviewer
 *          in TRUSTED_QA_REVIEWERS and distinct from the author (reviews are
 *          sorted defensively by submitted_at/id before the per-reviewer
 *          latest wins; a DISMISSED latest revokes that reviewer's approval,
 *          and a CHANGES_REQUESTED latest from ANY reviewer — trusted or not
 *          — blocks outright even while another trusted approval stands;
 *          stale approvals on other SHAs never count; approvers outside the
 *          allowlist never count). Reviews are read across ALL pages with a
 *          fail-closed cap (paginate.mjs).
 *          The one documented interim exception: author == reviewer ==
 *          michael-ai-agent[bot] when the attestation carries
 *          `- QA-Session: independent` (see independent-qa.mjs).
 *   6. mergeable_state is exactly `clean` and mergeable is strictly `true`
 *      (GitHub still computing mergeability — `mergeable=null` — as well as
 *      `false` or an absent/undefined value all fail closed).
 *
 * CLI (main): GITHUB_REPOSITORY + GITHUB_TOKEN plus the workflow_run payload
 * (GITHUB_EVENT_PATH, validated fail-closed by evaluateWorkflowRunTrigger)
 * or an operator `--pr N` override. Candidates come from
 * workflow_run.pull_requests, falling back to open-PR head-sha matching
 * (workflow_run.pull_requests is frequently EMPTY for fork-era events, so the
 * head-SHA lookup is the primary resolution path). Evidence (PR, check-runs,
 * reviews, changed files) is fetched with pagination and, immediately before
 * the merge call, RE-FETCHED and re-decided: a head SHA that moved since the
 * workflow_run payload, a mergeable value other than `true`, or any freshly
 * failing guard blocks with an exit-0 skip. Changed-file evidence is fetched
 * up to 300 paths (including each file's `previous_filename`, so rename-away
 * bypasses are visible); more (or a fetch failure) fails closed. Merges are
 * squash-only via PUT /pulls/{n}/merge guarded with the exact head `sha`,
 * with an explicit commit_title/commit_message built ONLY from the PR number
 * and head SHA (no author-controlled text or trailers ever reach the merge
 * commit), then dispatches production-verify with the merge SHA; a dispatch
 * failure is an ALERT that makes this CLI exit nonzero — the merge itself
 * stands (it cannot be un-merged) and is never silently downgraded to a
 * warning.
 *
 * Exit codes: 0 = merged or correctly skipped (external/untrusted/not-ready
 * are skips with a reason); 1 = API/usage error, or a post-merge
 * production-verify dispatch failure (alert in output + stderr).
 */
import process from "node:process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  latestDecisiveReviews,
  findBlockingChangesRequested,
  isTrustedQaReviewer,
  hasIndependentQaSessionLine,
  QA_SELF_APPROVAL_LOGIN,
  TRUSTED_QA_REVIEWERS,
} from "./independent-qa.mjs";
import { collectPages, PER_PAGE } from "./paginate.mjs";

/** Only these authors may ever be auto-merged (case-insensitive). */
export const TRUSTED_AUTHORS = Object.freeze([
  "Keepgoing-30",
  "michael-ai-agent[bot]",
]);

export { TRUSTED_QA_REVIEWERS };

export const GITHUB_ACTIONS_APP_ID = 15368;

/**
 * Critical delivery-policy paths. A PR touching ANY of these is never
 * auto-merged, even when every check is green: these files define the
 * delivery pipeline itself (workflows, CI scripts, risk/policy config,
 * deploy config, and the policy manifest). Merges for such PRs go through
 * the owner-authorized manual path with Critical review + independent QA.
 */
export const DELIVERY_POLICY_PATTERNS = Object.freeze([
  /^\.github\//, // workflows, ci/ policy manifest, everything under .github
  /^scripts\/ci\//, // risk engine, classifier, merge, rollback, auto-merge…
  /^openspec\/config\.ya?ml$/,
  /^cloudflare\.config\.(ts|js|mjs)$/,
  /^astro\.config\.(mjs|ts)$/,
  /(^|\/)wrangler[^/]*\.(json5?|jsonc|toml)$/, // wrangler.toml/json/jsonc variants — at the repo root OR in ANY directory (a nested wrangler.toml is still deploy config)
]);

/** Whether a changed-file path is a Critical delivery-policy path. */
export function isDeliveryPolicyPath(filePath) {
  if (typeof filePath !== "string" || filePath.length === 0) return false;
  const normalized = filePath.replace(/^\.\//, "");
  return DELIVERY_POLICY_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Whether the PR head moved since the workflow_run payload that triggered
 * this run (stale evidence → block; the newer run event will re-evaluate).
 */
export function headMovedSinceTrigger(triggerHeadSha, prHeadSha) {
  if (!triggerHeadSha || !prHeadSha) return false;
  return String(triggerHeadSha).toLowerCase() !== String(prHeadSha).toLowerCase();
}

const API_VERSION = "2022-11-28";
const USER_AGENT = "essex-collections-auto-merge";

export function isTrustedAuthor(login) {
  if (typeof login !== "string" || login.length === 0) return false;
  const lower = login.toLowerCase();
  return TRUSTED_AUTHORS.some((trusted) => trusted.toLowerCase() === lower);
}

/** A check we are allowed to trust: created by the GitHub Actions app. */
export function isTrustedCheck(check) {
  if (!check || typeof check !== "object") return false;
  if (check.app?.id === GITHUB_ACTIONS_APP_ID) return true;
  return check.app?.slug === "github-actions";
}

// ---------------------------------------------------------------------------
// workflow_run trigger validation (pure)
// ---------------------------------------------------------------------------

/** The only workflow path whose completed runs may trigger auto-merge. */
export const CI_WORKFLOW_PATH = ".github/workflows/ci.yml";

/**
 * The only workflow_run events whose completion may trigger auto-merge:
 * pull-request CI and review-triggered CI reruns. Anything else (dispatch,
 * nightly workflow_call, push) is filtered out fail-closed.
 */
export const TRIGGERING_RUN_EVENTS = Object.freeze([
  "pull_request",
  "pull_request_review",
]);

/**
 * Pure validation of the workflow_run event payload that triggered this run
 * (GITHUB_EVENT_PATH). Every clause fails closed:
 *   - `workflow_run` object present;
 *   - conclusion is exactly `success`;
 *   - event is pull_request or pull_request_review;
 *   - path is exactly `.github/workflows/ci.yml` (another workflow's
 *     completion — even a same-named check inside it — never triggers);
 *   - head_sha present (the evidence anchor);
 *   - head_repository.id === repository.id, with both ids present: a fork
 *     run (or a payload missing either id) can never trigger a merge.
 * @param {object|null} payload parsed workflow_run event payload
 * @returns {{ok: boolean, reasons: Array<{guard: string, why: string}>,
 *            headSha: string|null}}
 */
export function evaluateWorkflowRunTrigger(payload) {
  const reasons = [];
  const push = (guard, why) => reasons.push({ guard, why });
  const run = payload?.workflow_run ?? null;
  if (!run || typeof run !== "object") {
    push(
      "workflow-run-missing",
      "event payload carries no workflow_run object — the triggering CI run cannot be verified (fail closed)",
    );
    return { ok: false, reasons, headSha: null };
  }

  const conclusion = String(run.conclusion ?? "").toLowerCase();
  if (conclusion !== "success") {
    push(
      "workflow-run-conclusion",
      `triggering run concluded ${run.conclusion ?? "unknown"}, expected success (fail closed)`,
    );
  }

  const event = typeof run.event === "string" ? run.event : null;
  if (!event || !TRIGGERING_RUN_EVENTS.includes(event)) {
    push(
      "workflow-run-event",
      `triggering run event is ${event ?? "unknown"}, expected ${TRIGGERING_RUN_EVENTS.join(" or ")} — only pull-request CI runs may trigger auto-merge`,
    );
  }

  const runPath = typeof run.path === "string" ? run.path : null;
  if (runPath !== CI_WORKFLOW_PATH) {
    push(
      "workflow-run-path",
      `triggering run path is ${runPath ?? "unknown"}, expected ${CI_WORKFLOW_PATH} — only the CI workflow's completion may trigger auto-merge (fail closed)`,
    );
  }

  const headSha =
    typeof run.head_sha === "string" && run.head_sha.length > 0
      ? run.head_sha
      : null;
  if (!headSha) {
    push(
      "workflow-run-head-sha",
      "workflow_run.head_sha is missing — there is no commit to anchor evidence to (fail closed)",
    );
  }

  const baseRepoId = payload?.repository?.id ?? run.repository?.id ?? null;
  const headRepoId = run.head_repository?.id ?? null;
  if (typeof baseRepoId !== "number" || typeof headRepoId !== "number") {
    push(
      "workflow-run-repo-ids",
      "repository/head_repository ids are missing from the payload — cannot prove the run is same-repository (fail closed)",
    );
  } else if (headRepoId !== baseRepoId) {
    push(
      "workflow-run-fork",
      `run head repository id ${headRepoId} does not equal repository id ${baseRepoId} — fork/external workflow runs never trigger auto-merge`,
    );
  }

  return { ok: reasons.length === 0, reasons, headSha };
}

/**
 * Extract the workflow-run id from a check-run's `details_url`
 * (`…/actions/runs/{id}` or `…/actions/runs/{id}/job/{id}`). Returns null
 * when the URL carries no run id — callers then fall back to the enforced
 * minimum (trusted app slug + exact success + latest id).
 */
export function workflowRunIdFromDetailsUrl(detailsUrl) {
  if (typeof detailsUrl !== "string" || detailsUrl.length === 0) return null;
  const match = detailsUrl.match(/\/actions\/runs\/(\d+)/);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * Explicit squash commit title + message for the merge API. Built ONLY from
 * the PR number and the head SHA — never the PR title, body, branch name, or
 * any commit message — so no author-controlled text (trailers such as
 * Co-Authored-By/Signed-off-by, commands, links) can ride into `main`
 * through the merge commit.
 * @param {{prNumber: number|string, headSha: string}} input
 * @returns {{commit_title: string, commit_message: string}}
 */
export function squashCommitMessage({ prNumber, headSha }) {
  const sha = String(headSha ?? "");
  const short = sha.slice(0, 7);
  return {
    commit_title: `PR #${prNumber} squash ${short}`,
    commit_message: `Automated squash merge of PR #${prNumber} at ${sha}. Verified by fail-closed auto-merge guards on the exact head SHA.`,
  };
}

/** Latest (highest id) completed check-run with this name on this SHA. */
export function pickLatestCheckRun(checkRuns, name, headSha) {
  const matching = (Array.isArray(checkRuns) ? checkRuns : []).filter(
    (check) =>
      check?.name === name &&
      (!headSha ||
        !check.head_sha ||
        String(check.head_sha).toLowerCase() ===
          String(headSha).toLowerCase()),
  );
  if (matching.length === 0) return null;
  return matching.reduce((latest, check) =>
    Number(check.id ?? 0) > Number(latest.id ?? 0) ? check : latest,
  );
}

/**
 * Whether independent QA was part of the required gate matrix for this head.
 * Derived from the check-run itself: a skipped (or never-created) job means
 * the classifier did not require the gate; any other conclusion means it ran
 * and therefore its approval requirement applies.
 */
export function deriveQaRequired(checkRuns) {
  const qa = pickLatestCheckRun(checkRuns, "independent-qa");
  if (!qa) return false;
  if (!isTrustedCheck(qa)) return true; // untrusted claim → require proof
  const conclusion = String(qa.conclusion ?? "").toLowerCase();
  if (qa.status !== "completed") return true; // pending → treat as required
  return conclusion !== "skipped" && conclusion !== "neutral";
}

/**
 * Pure auto-merge decision.
 * @param {{repository: string, headSha: string, qaRequired?: boolean,
 *          pr: {number?: number, state?: string, draft?: boolean,
 *               base?: {ref?: string}, mergeable_state?: string,
 *               mergeable?: boolean|null,
 *               head?: {sha?: string, repo?: {full_name?: string}|null},
 *               user?: {login?: string}},
 *          checkRuns?: Array, reviews?: Array|null,
 *          gateWorkflowPath?: string|null}} input
 * @returns {{schema: string, ok: boolean, action: "merge"|"skip",
 *            reasons: Array<{guard: string, why: string}>, headSha: string|null,
 *            prNumber: number|null, qaRequired: boolean}}
 */
export function evaluateAutoMerge(input = {}) {
  const reasons = [];
  const pr = input.pr ?? {};
  const repository = input.repository ?? null;
  const headSha =
    typeof input.headSha === "string" && input.headSha
      ? input.headSha
      : (pr.head?.sha ?? null);
  const qaRequired = input.qaRequired === true;
  const push = (guard, why) => reasons.push({ guard, why });

  // 1. PR shape
  if (String(pr.state ?? "").toLowerCase() !== "open") {
    push("pr-not-open", `PR is ${pr.state ?? "unknown"}, not open`);
  }
  if (pr.base?.ref !== "main") {
    push(
      "base-not-main",
      `base is ${pr.base?.ref ?? "unknown"}, expected main — only main-targeting PRs auto-merge`,
    );
  }

  // 2. External/fork PRs are never auto-merged.
  const headRepo = pr.head?.repo?.full_name ?? null;
  if (!repository || !headRepo || headRepo.toLowerCase() !== repository.toLowerCase()) {
    push(
      "external-fork",
      `head repository "${headRepo ?? "unknown"}" is not "${repository}" — external PRs never auto-merge`,
    );
  }

  // 3. Trusted author allowlist (case-insensitive).
  const author = pr.user?.login ?? null;
  if (!isTrustedAuthor(author)) {
    push(
      "untrusted-author",
      `author "${author ?? "unknown"}" is not in the trusted allowlist`,
    );
  }

  // 3b. Delivery-policy block: Critical pipeline changes never auto-merge.
  // Missing/unverifiable file evidence fails closed.
  const changedFiles = input.changedFiles;
  if (!Array.isArray(changedFiles)) {
    push(
      "files-unavailable",
      "no PR changed-file list was supplied — cannot prove the change avoids delivery-policy paths (fail closed)",
    );
  } else {
    const hits = changedFiles.filter((file) => isDeliveryPolicyPath(file));
    if (hits.length > 0) {
      push(
        "delivery-policy",
        `PR touches delivery-policy file(s): ${hits.slice(0, 5).join(", ")}${hits.length > 5 ? `, … (${hits.length} total)` : ""} — Critical delivery-policy changes are never auto-merged; use the owner-authorized manual merge with Critical review and independent QA`,
      );
    }
  }

  // 4. Readiness: not draft, clean mergeable state, head not moved.
  if (pr.draft === true) push("draft", "PR is a draft");
  const mergeableState = String(pr.mergeable_state ?? "").toLowerCase();
  if (mergeableState !== "clean") {
    push(
      "mergeable-state",
      `mergeable_state is ${pr.mergeable_state ?? "unknown"}, expected clean`,
    );
  }
  if (pr.mergeable === null) {
    push(
      "mergeable-pending",
      "GitHub is still computing mergeability (mergeable=null) — fail closed",
    );
  } else if (pr.mergeable !== true) {
    // Absent/undefined/false mergeable is NOT mergeable evidence: only an
    // explicit `true` from GitHub satisfies the guard (fail closed).
    push(
      "mergeable-not-true",
      `mergeable is ${pr.mergeable === undefined ? "absent (undefined)" : JSON.stringify(pr.mergeable)} — GitHub must report mergeable=true (fail closed)`,
    );
  }
  if (!headSha) {
    push("head-unresolved", "head SHA unavailable; cannot verify checks");
  } else if (
    typeof pr.head?.sha === "string" &&
    pr.head.sha.toLowerCase() !== headSha.toLowerCase()
  ) {
    push(
      "head-moved",
      `PR head is ${pr.head.sha} but checks were read for ${headSha}`,
    );
  }

  // 5a. quality-gate check-run on the exact head SHA, trusted app, success.
  const checkRuns = Array.isArray(input.checkRuns) ? input.checkRuns : null;
  if (!headSha) {
    // head-unresolved already recorded; nothing further can be verified.
  } else if (checkRuns === null) {
    push("checks-unavailable", "no check-run evidence was supplied");
  } else {
    const gate = pickLatestCheckRun(checkRuns, "quality-gate", headSha);
    if (!gate) {
      push("quality-gate-missing", "no quality-gate check-run on the exact head SHA");
    } else if (!isTrustedCheck(gate)) {
      push(
        "quality-gate-untrusted",
        "quality-gate check-run is not from the trusted GitHub Actions app",
      );
    } else if (gate.status !== "completed") {
      push(
        "quality-gate-pending",
        `quality-gate is ${gate.status}, not completed`,
      );
    } else if (String(gate.conclusion ?? "").toLowerCase() !== "success") {
      push(
        "quality-gate-failed",
        `quality-gate concluded ${gate.conclusion ?? "unknown"}`,
      );
    } else if (
      // Provenance check (when API data is available): the check-run must
      // belong to a workflow run of .github/workflows/ci.yml — a same-named
      // check from another workflow (or a spoofed details_url pointing
      // elsewhere) never counts. `gateWorkflowPath === null/undefined` means
      // details_url carried no run id; the app allowlist + exact success +
      // latest-id rules above remain the enforced minimum in that case.
      typeof input.gateWorkflowPath === "string" &&
      input.gateWorkflowPath.length > 0 &&
      input.gateWorkflowPath !== CI_WORKFLOW_PATH
    ) {
      push(
        "quality-gate-wrong-workflow",
        `quality-gate check-run belongs to workflow run path ${input.gateWorkflowPath}, expected ${CI_WORKFLOW_PATH} — only the CI workflow's quality-gate may authorize a merge`,
      );
    }

    // 5b. independent-qa check-run semantics.
    const qaCheck = pickLatestCheckRun(checkRuns, "independent-qa", headSha);
    if (qaCheck && !isTrustedCheck(qaCheck)) {
      push(
        "independent-qa-untrusted",
        "independent-qa check-run is not from the trusted GitHub Actions app",
      );
    } else if (qaCheck) {
      const conclusion = String(qaCheck.conclusion ?? "").toLowerCase();
      const acceptable =
        qaCheck.status === "completed" &&
        (conclusion === "success" || conclusion === "skipped");
      if (!acceptable) {
        push(
          "independent-qa-not-success",
          `independent-qa is ${qaCheck.status}/${qaCheck.conclusion ?? "pending"} on the head SHA`,
        );
      }
    } else if (qaRequired) {
      push(
        "independent-qa-missing",
        "independent-qa is required for this change but no check-run exists on the head SHA",
      );
    }

    // 5c. Defense in depth when QA is required: the authenticated APPROVED
    // review must exist on the exact head SHA, by a reviewer in
    // TRUSTED_QA_REVIEWERS who is distinct from the author. The latest
    // decisive review per reviewer wins (a dismissal or changes-requested
    // revokes an earlier approval). A random public approver never counts,
    // even if the PR body names them. Interim exception (mirrors
    // independent-qa.mjs): author == reviewer == the QA bot only when the
    // attestation carries `- QA-Session: independent`.
    if (qaRequired) {
      const reviews = input.reviews;
      if (!Array.isArray(reviews)) {
        push(
          "qa-reviews-unavailable",
          "independent QA required but no review evidence was supplied",
        );
      } else {
        // Cross-reviewer revocation: the LATEST decisive review of ANY
        // reviewer being CHANGES_REQUESTED blocks the merge even while a
        // trusted approval stands. Reviews are ordered defensively
        // (submitted_at/id) inside latestDecisiveReviews, so a dismissal or
        // changes-requested listed before the approval it revokes still wins
        // as the reviewer's latest. A DISMISSED latest review of the approver
        // removes that approval entirely and is caught by the approval search
        // below (stale/revoked messaging).
        const blocking = findBlockingChangesRequested(reviews);
        if (blocking) {
          push(
            "qa-changes-requested",
            `latest decisive review by ${blocking.user?.login ?? "unknown"} is CHANGES_REQUESTED — a changes-requested review from any reviewer blocks the QA gate and auto-merge, even when another trusted approval stands`,
          );
        }
        const authorLower = String(author ?? "").toLowerCase();
        const selfQaException =
          authorLower === QA_SELF_APPROVAL_LOGIN.toLowerCase() &&
          hasIndependentQaSessionLine(
            typeof pr.body === "string" ? pr.body : null,
          );
        const approval = latestDecisiveReviews(reviews).find((review) => {
          const login = review?.user?.login?.toLowerCase();
          if (
            review.state !== "APPROVED" ||
            typeof review.commit_id !== "string" ||
            review.commit_id.toLowerCase() !== headSha.toLowerCase() ||
            !login ||
            !isTrustedQaReviewer(login)
          ) {
            return false;
          }
          if (login !== authorLower) return true;
          return (
            login === QA_SELF_APPROVAL_LOGIN.toLowerCase() && selfQaException
          );
        });
        if (!approval) {
          const staleApproved = (reviews ?? []).find(
            (review) =>
              review?.state === "APPROVED" &&
              typeof review.commit_id === "string" &&
              review.commit_id.toLowerCase() !== headSha.toLowerCase(),
          );
          const revoked = latestDecisiveReviews(reviews).some(
            (review) =>
              review.state !== "APPROVED" &&
              review?.user?.login?.toLowerCase() !== authorLower,
          );
          const untrustedApprover = latestDecisiveReviews(reviews).some(
            (review) =>
              review.state === "APPROVED" &&
              review?.commit_id?.toLowerCase() === headSha.toLowerCase() &&
              !isTrustedQaReviewer(review?.user?.login),
          );
          push(
            "qa-approval-missing",
            staleApproved
              ? `stale approval on ${staleApproved.commit_id.slice(0, 7)} does not cover head ${headSha.slice(0, 7)}`
              : revoked
                ? "latest decisive review is dismissed or changes-requested — approval revoked"
                : untrustedApprover
                  ? "approval on the exact head SHA is from a reviewer outside TRUSTED_QA_REVIEWERS — never counts, even if named in the PR body"
                  : "no authenticated APPROVED review on the exact head SHA by a trusted QA reviewer distinct from the author (self-approval blocked unless the documented interim exception applies)",
          );
        }
      }
    }
  }

  const ok = reasons.length === 0;
  return {
    schema: "essex-collections.auto-merge.v1",
    ok,
    action: ok ? "merge" : "skip",
    reasons,
    headSha,
    prNumber: pr.number ?? null,
    qaRequired,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function apiHeaders(token) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "User-Agent": USER_AGENT,
    "X-GitHub-Api-Version": API_VERSION,
  };
}

async function ghFetch(url, { token, method = "GET", body, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, {
    method,
    headers: {
      ...apiHeaders(token),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    throw new Error(
      `GitHub API ${method} ${url} returned HTTP ${response.status}: ${text.slice(0, 400)}`,
    );
  }
  return parsed;
}

function parseArgs(argv) {
  const args = { pr: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--pr") args.pr = Number(argv[++i]);
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (args.pr !== null && !Number.isInteger(args.pr)) {
    throw new Error("--pr must be an integer");
  }
  return args;
}

/** Candidate PR numbers for this workflow_run payload or --pr override. */
export function candidatePrNumbers(payload, prOverride) {
  if (prOverride) return [prOverride];
  const listed = payload?.workflow_run?.pull_requests;
  if (Array.isArray(listed) && listed.length > 0) {
    return listed.map((pr) => pr.number).filter(Number.isInteger);
  }
  return []; // workflow_run.pull_requests is often empty → caller falls back to open-PR head-sha matching
}

async function openPrNumbersForHead(repo, token, headSha, fetchImpl) {
  const prs = await ghFetch(
    `https://api.github.com/repos/${repo}/pulls?state=open&per_page=100`,
    { token, fetchImpl },
  );
  return (prs ?? [])
    .filter(
      (pr) =>
        typeof pr?.head?.sha === "string" &&
        pr.head.sha.toLowerCase() === String(headSha).toLowerCase(),
    )
    .map((pr) => pr.number);
}

export async function dispatchProductionVerify(repo, token, commit, fetchImpl) {
  await ghFetch(
    `https://api.github.com/repos/${repo}/actions/workflows/production-verify.yml/dispatches`,
    {
      token,
      method: "POST",
      body: { ref: "main", inputs: { commit } },
      fetchImpl,
    },
  );
}

/** Max changed-file paths accepted as delivery-policy evidence (fail closed above). */
export const MAX_CHANGED_FILES = 300;

/**
 * Paginated PR changed-file paths (up to MAX_CHANGED_FILES entries). Each
 * entry contributes BOTH `filename` and `previous_filename` when present, so
 * renaming a delivery-policy file AWAY still shows the old (policy) path in
 * the evidence. The 300-file limit counts API entries (the PR's file count);
 * a fetch failure, a non-array payload, or a PR over the limit throws —
 * callers fail closed.
 */
export async function fetchPullRequestFiles(repo, number, token, fetchImpl) {
  const files = [];
  let entryCount = 0;
  // 4 pages × 100 = 400, so a PR with >300 paths is detectable.
  for (let page = 1; page <= 4; page += 1) {
    const batch = await ghFetch(
      `https://api.github.com/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`,
      { token, fetchImpl },
    );
    if (!Array.isArray(batch)) {
      throw new Error("pull request files API returned a non-array payload");
    }
    entryCount += batch.length;
    for (const file of batch) {
      if (typeof file?.filename === "string") files.push(file.filename);
      if (
        typeof file?.previous_filename === "string" &&
        file.previous_filename.length > 0 &&
        file.previous_filename !== file.filename
      ) {
        files.push(file.previous_filename);
      }
    }
    if (batch.length < 100) break;
  }
  if (entryCount > MAX_CHANGED_FILES) {
    throw new Error(
      `pull request changes ${entryCount} files — over the ${MAX_CHANGED_FILES}-file evidence limit; fail closed`,
    );
  }
  return files;
}

/**
 * Fetch the complete evidence set for one PR: PR metadata, check-runs on the
 * exact head SHA, changed files, and reviews when QA is required. Returns
 * `{...evidence}` on success or `{pr, headSha, error: {guard, why}}` when any
 * evidence is missing, stale, or unverifiable (callers skip fail-closed).
 */
export async function gatherEvidence({
  repo,
  token,
  number,
  triggerHeadSha = null,
  fetchImpl = fetch,
}) {
  const pr = await ghFetch(
    `https://api.github.com/repos/${repo}/pulls/${number}`,
    { token, fetchImpl },
  );
  const headSha = pr?.head?.sha ?? triggerHeadSha;
  if (!headSha) {
    return {
      pr,
      headSha: null,
      error: { guard: "head-unresolved", why: "no head SHA available" },
    };
  }
  if (headMovedSinceTrigger(triggerHeadSha, pr?.head?.sha)) {
    return {
      pr,
      headSha,
      error: {
        guard: "head-moved-since-trigger",
        why: `PR head is ${pr.head.sha} but this workflow_run fired for ${triggerHeadSha} — evidence is stale; the newer run event will re-evaluate`,
      },
    };
  }

  const checkPayload = await ghFetch(
    `https://api.github.com/repos/${repo}/commits/${headSha}/check-runs?per_page=100`,
    { token, fetchImpl },
  );
  const checkRuns = checkPayload?.check_runs ?? [];
  if ((checkPayload?.total_count ?? 0) > 100) {
    throw new Error(
      "more than 100 check-runs on head; cannot verify complete evidence",
    );
  }

  // Quality-gate provenance (when API data is available): resolve the
  // workflow run behind the gate check-run's details_url and read its path,
  // so evaluateAutoMerge can require .github/workflows/ci.yml itself. A
  // details_url with no run id leaves this null — the enforced minimum then
  // is the trusted-app allowlist + exact success + latest-id rules. A run id
  // that cannot be read fails closed (unverifiable provenance).
  let gateWorkflowPath = null;
  const gateCheck = pickLatestCheckRun(checkRuns, "quality-gate", headSha);
  const gateRunId = workflowRunIdFromDetailsUrl(gateCheck?.details_url);
  if (gateRunId !== null) {
    try {
      const gateRun = await ghFetch(
        `https://api.github.com/repos/${repo}/actions/runs/${gateRunId}`,
        { token, fetchImpl },
      );
      if (typeof gateRun?.path !== "string" || gateRun.path.length === 0) {
        return {
          pr,
          headSha,
          error: {
            guard: "quality-gate-workflow-unverified",
            why: `workflow run ${gateRunId} behind the quality-gate check carries no workflow path — provenance cannot be verified (fail closed)`,
          },
        };
      }
      gateWorkflowPath = gateRun.path;
    } catch (err) {
      return {
        pr,
        headSha,
        error: {
          guard: "quality-gate-workflow-unverified",
          why: `cannot read workflow run ${gateRunId} behind the quality-gate check (fail closed): ${err.message}`,
        },
      };
    }
  }

  let changedFiles;
  try {
    changedFiles = await fetchPullRequestFiles(repo, number, token, fetchImpl);
  } catch (err) {
    return {
      pr,
      headSha,
      error: {
        guard: "delivery-policy-unverified",
        why: `cannot verify the changed-file list (fail closed): ${err.message}`,
      },
    };
  }

  const qaRequired = deriveQaRequired(checkRuns);
  // Reviews must be read across ALL pages (bounded, fail-closed cap): a
  // dismissal or changes-requested on a later page revokes an approval seen
  // on page 1, so single-page evidence is incomplete evidence.
  const reviews = qaRequired
    ? await collectPages((page) =>
        ghFetch(
          `https://api.github.com/repos/${repo}/pulls/${number}/reviews?per_page=${PER_PAGE}&page=${page}`,
          { token, fetchImpl },
        ),
      )
    : null;

  return {
    pr,
    headSha,
    checkRuns,
    reviews,
    changedFiles,
    qaRequired,
    gateWorkflowPath,
  };
}

export async function main({
  env = process.env,
  argv = process.argv.slice(2),
  fetchFn = fetch,
} = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`auto-merge: ${err.message}`);
    return 1;
  }
  if (args.help) {
    console.log(
      "Usage: node scripts/ci/auto-merge.mjs [--pr <n>]  (env: GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_EVENT_PATH)",
    );
    return 0;
  }

  const repo = env.GITHUB_REPOSITORY ?? null;
  const token = env.GITHUB_TOKEN ?? env.GH_TOKEN ?? null;
  if (!repo || !token) {
    console.error(
      "auto-merge: GITHUB_REPOSITORY and GITHUB_TOKEN are required (fail closed)",
    );
    return 1;
  }

  let payload = null;
  if (env.GITHUB_EVENT_PATH && existsSync(env.GITHUB_EVENT_PATH)) {
    try {
      payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    } catch (err) {
      console.error(`auto-merge: cannot parse event payload: ${err.message}`);
      return 1;
    }
  }

  // Trigger validation (fail closed, skipped only for the explicit operator
  // --pr override): the workflow_run payload must prove this is a completed,
  // successful CI run (.github/workflows/ci.yml) for a same-repository
  // pull_request/pull_request_review head. Anything else is a skip with
  // reasons — it never proceeds to evidence gathering, and never merges.
  let triggerHeadSha = null;
  if (!args.pr) {
    const trigger = evaluateWorkflowRunTrigger(payload);
    if (!trigger.ok) {
      console.log(
        JSON.stringify(
          {
            schema: "essex-collections.auto-merge.v1",
            ok: false,
            action: "skip",
            reasons: trigger.reasons,
            decisions: [],
          },
          null,
          2,
        ),
      );
      return 0;
    }
    triggerHeadSha = trigger.headSha;
  } else {
    // Operator override: payload may be absent; freshness then compares
    // against workflow_run.head_sha when the payload exists.
    triggerHeadSha = payload?.workflow_run?.head_sha ?? null;
  }

  // Post-merge production-verify dispatch failures alert and exit nonzero
  // (the merge itself stands — it is never silently downgraded to a warning).
  const alerts = [];

  try {
    let numbers = candidatePrNumbers(payload, args.pr);
    if (numbers.length === 0) {
      if (args.pr) numbers = [args.pr];
      else if (triggerHeadSha) {
        // workflow_run.pull_requests is frequently empty (fork-era runs and
        // some completed-run deliveries) — resolve candidates by matching
        // open PRs' head SHA against the triggering run's head_sha.
        numbers = await openPrNumbersForHead(repo, token, triggerHeadSha, fetchFn);
      }
      if (numbers.length === 0) {
        console.log(
          JSON.stringify(
            {
              schema: "essex-collections.auto-merge.v1",
              ok: false,
              action: "skip",
              reasons: [
                {
                  guard: "no-candidate-pr",
                  why: "workflow_run lists no PRs and no open PR matches the head SHA",
                },
              ],
              decisions: [],
            },
            null,
            2,
          ),
        );
        return 0;
      }
    }

    const decisions = [];
    for (const number of numbers) {
      const first = await gatherEvidence({
        repo,
        token,
        number,
        triggerHeadSha,
        fetchImpl: fetchFn,
      });
      if (first.error) {
        decisions.push({
          pr: number,
          ok: false,
          action: "skip",
          reasons: [first.error],
          merged: false,
        });
        continue;
      }

      const decision = evaluateAutoMerge({
        repository: repo,
        headSha: first.headSha,
        qaRequired: first.qaRequired,
        pr: first.pr,
        checkRuns: first.checkRuns,
        reviews: first.reviews,
        changedFiles: first.changedFiles,
        gateWorkflowPath: first.gateWorkflowPath,
      });
      const record = { pr: number, headSha: first.headSha, ...decision };

      if (decision.ok) {
        // Freshness: re-fetch PR, check-runs, reviews, and changed files
        // immediately before the merge call — the payload-era evidence above
        // may already be stale. Any drift or newly failing guard skips.
        const fresh = await gatherEvidence({
          repo,
          token,
          number,
          triggerHeadSha,
          fetchImpl: fetchFn,
        });
        let freshDecision = null;
        if (fresh.error) {
          record.mergeBlocked = [fresh.error];
        } else if (fresh.pr?.mergeable !== true) {
          // mergeable must be strictly true at merge time: null (still
          // computing), false, or absent/undefined all fail closed.
          record.mergeBlocked = [
            fresh.pr?.mergeable === null
              ? {
                  guard: "mergeable-pending",
                  why: "GitHub is still computing mergeability (mergeable=null) at merge time — fail closed",
                }
              : {
                  guard: "mergeable-not-true",
                  why: `mergeable is ${fresh.pr?.mergeable === undefined ? "absent (undefined)" : JSON.stringify(fresh.pr.mergeable)} at merge time — GitHub must report mergeable=true (fail closed)`,
                },
          ];
        } else {
          freshDecision = evaluateAutoMerge({
            repository: repo,
            headSha: fresh.headSha,
            qaRequired: fresh.qaRequired,
            pr: fresh.pr,
            checkRuns: fresh.checkRuns,
            reviews: fresh.reviews,
            changedFiles: fresh.changedFiles,
            gateWorkflowPath: fresh.gateWorkflowPath,
          });
          if (!freshDecision.ok) {
            record.mergeBlocked = freshDecision.reasons;
          }
        }

        if (!record.mergeBlocked) {
          const headSha = fresh.headSha;
          // Explicit squash title/message: built ONLY from the PR number and
          // head SHA — never the PR title, body, or any commit message — so
          // no author-controlled text or trailers reach the merge commit.
          const squash = squashCommitMessage({
            prNumber: number,
            headSha,
          });
          const merged = await ghFetch(
            `https://api.github.com/repos/${repo}/pulls/${number}/merge`,
            {
              token,
              method: "PUT",
              body: {
                sha: headSha,
                merge_method: "squash",
                commit_title: squash.commit_title,
                commit_message: squash.commit_message,
              },
              fetchImpl: fetchFn,
            },
          );
          if (merged?.merged !== true) {
            throw new Error(
              `merge API accepted the request but reported merged=false: ${JSON.stringify(merged).slice(0, 200)}`,
            );
          }
          record.ok = freshDecision?.ok === true;
          record.merged = true;
          record.mergedSha = merged.sha ?? headSha;
          record.headSha = headSha;
          record.squash = squash;
          // Post-merge production verification dispatch with the merge SHA.
          // A failure here cannot un-merge, but it is an ALERT: recorded in
          // the output and reflected in a nonzero exit code — never a silent
          // warning.
          try {
            await dispatchProductionVerify(repo, token, record.mergedSha, fetchFn);
            record.productionVerifyDispatched = true;
          } catch (err) {
            record.productionVerifyDispatched = false;
            const alert = `merge of PR #${number} succeeded (${record.mergedSha}) but the production-verify dispatch FAILED: ${err.message} — the merge stands; run production-verify manually`;
            record.alert = alert;
            alerts.push(alert);
            console.error(`auto-merge: ALERT: ${alert}`);
          }
        } else {
          record.ok = false;
          record.action = "skip";
          record.merged = false;
        }
      } else {
        record.merged = false;
      }
      decisions.push(record);
    }

    console.log(
      JSON.stringify(
        {
          schema: "essex-collections.auto-merge.v1",
          mergedAny: decisions.some((d) => d.merged === true),
          alerts,
          decisions,
        },
        null,
        2,
      ),
    );
    return alerts.length > 0 ? 1 : 0;
  } catch (err) {
    console.error(`auto-merge: error: ${err.message}`);
    return 1;
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exit(await main());
}
