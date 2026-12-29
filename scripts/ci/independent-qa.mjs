#!/usr/bin/env node
/**
 * Independent QA gate verifier.
 *
 * For High/Critical changes the quality matrix requires independent QA.
 * The PR body is author-editable, so a PASS attestation written there is
 * only a record — it never satisfies the gate on its own. The gate passes
 * only when GitHub itself holds an authenticated APPROVED review, submitted
 * by a trusted QA reviewer (TRUSTED_QA_REVIEWERS allowlist) distinct from
 * the PR author, on the exact head commit. That review is the trusted
 * attestation; the PR-body section documents who reviewed, the verdict, the
 * reviewed commit, and the findings, and must name the same reviewer that
 * GitHub recorded.
 *
 * Interim self-approval exception: while only one QA identity exists, the
 * author may equal the reviewer only when both are `michael-ai-agent[bot]`
 * AND the attestation contains the line `- QA-Session: independent` with the
 * exact commit/verdict/reviewer match already required above. Any other
 * self-approval — and any approver outside the allowlist, even if the PR
 * body names them — fails closed. Recommended one-time setup to remove this
 * exception: register a second QA GitHub App identity and add it to
 * TRUSTED_QA_REVIEWERS (see docs/ci/github-settings.md).
 *
 * Required PR-body format:
 *
 *   ## Independent QA
 *   - Reviewer: <github-login> (<name/model>)
 *   - Verdict: PASS
 *   - Commit: <full or short sha of the reviewed head>
 *   - Findings: none (or list)
 *
 * Review evidence is read from the GitHub API (public repo: unauthenticated
 * read works; GITHUB_TOKEN/GH_TOKEN is used when present). Repository, PR
 * number, and PR author come from the Actions event payload
 * (GITHUB_EVENT_PATH / GITHUB_REPOSITORY) or PR_NUMBER / PR_AUTHOR env.
 * Any missing evidence fails closed.
 *
 * For non-PR events (manual dispatch / nightly) there is no PR to review;
 * static document checks are performed but cannot substitute for
 * independent QA.
 *
 * Inputs (env): PR_BODY, HEAD_SHA, GITHUB_EVENT_NAME, GITHUB_EVENT_PATH,
 * GITHUB_REPOSITORY, PR_NUMBER, PR_AUTHOR, GITHUB_TOKEN (optional).
 * Exit 0 = verified; exit 1 = blocked.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectPages, PER_PAGE } from "./paginate.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

/** Only these logins may satisfy independent QA as the authenticated reviewer. */
export const TRUSTED_QA_REVIEWERS = Object.freeze([
  "michael-ai-agent[bot]",
  "Keepgoing-30",
]);

/**
 * The single identity permitted to self-approve under the documented interim
 * exception (author == reviewer == this login, plus `- QA-Session: independent`
 * in the attestation). Every other self-approval is blocked.
 */
export const QA_SELF_APPROVAL_LOGIN = "michael-ai-agent[bot]";

export function isTrustedQaReviewer(login) {
  if (typeof login !== "string" || login.length === 0) return false;
  const lower = login.toLowerCase();
  return TRUSTED_QA_REVIEWERS.some((trusted) => trusted.toLowerCase() === lower);
}

/**
 * Whether the PR-body Independent QA section records an independent session
 * (`- QA-Session: independent`). The body is author-editable, so this line
 * never satisfies the gate alone — it only unlocks the interim self-approval
 * exception for QA_SELF_APPROVAL_LOGIN, where the authenticated review on the
 * exact head SHA remains the trusted evidence.
 */
export function hasIndependentQaSessionLine(body) {
  const section =
    typeof body === "string" ? extractSection(body, "Independent QA") : null;
  if (section === null) return false;
  return /(?:^|\n)[ \t]*[-*][ \t]*QA-Session[ \t]*:[ \t]*independent[ \t]*(?=\n|$)/i.test(
    section,
  );
}

export const REQUIRED_DOCS = Object.freeze([
  "docs/ci/overview.md",
  "docs/ci/risk-classification.md",
  "docs/ci/ci-pipeline.md",
  "docs/ci/self-healing.md",
  "docs/ci/github-settings.md",
  "docs/ci/cloudflare-deployment.md",
  "docs/ci/rollback.md",
  "docs/ci/maintenance.md",
  "docs/ci/testing.md",
  "docs/ci/autonomous-workflow.md",
]);

function extractSection(body, heading) {
  if (typeof body !== "string") return null;
  const lines = body.split("\n");
  const wanted = heading.trim().toLowerCase();
  const start = lines.findIndex((line) => {
    if (!/^#+\s+/.test(line)) return false;
    return (
      line
        .replace(/^#+\s*/, "")
        .trim()
        .toLowerCase() === wanted
    );
  });
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^##\s+/.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/**
 * Defensive chronological order for reviews. GitHub returns reviews
 * oldest-first, but the gate must not depend on array order: a page merge, a
 * re-fetch, or a caller-supplied list could arrive in any order, and "last in
 * the array" is not a trustworthy proxy for "latest". Sort by `submitted_at`,
 * tie-broken by the monotonically increasing review `id`; a field missing
 * from EITHER review is not comparable, so that pair falls through to the
 * stable sort's original relative order.
 */
function compareReviewRecency(a, b) {
  const ta = a?.submitted_at;
  const tb = b?.submitted_at;
  if (typeof ta === "string" && typeof tb === "string" && ta !== tb) {
    return ta < tb ? -1 : 1;
  }
  const ia = Number(a?.id);
  const ib = Number(b?.id);
  if (Number.isFinite(ia) && Number.isFinite(ib) && ia !== ib) {
    return ia - ib;
  }
  return 0; // stable sort keeps the caller's order for ties/missing metadata
}

/**
 * Latest decisive review state per reviewer. Comments do not revoke an
 * approval; CHANGES_REQUESTED and DISMISSED do. Reviews are sorted
 * defensively (submitted_at/id) before the per-reviewer latest wins, so a
 * dismissal or changes-requested listed BEFORE the approval it revokes still
 * revokes it.
 */
export function latestDecisiveReviews(reviews) {
  const ordered = [...(reviews ?? [])].sort(compareReviewRecency);
  const latest = new Map();
  for (const review of ordered) {
    const login = review?.user?.login;
    const state = review?.state;
    if (!login || !["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(state)) {
      continue;
    }
    latest.set(login.toLowerCase(), review);
  }
  return [...latest.values()];
}

/**
 * The first reviewer whose LATEST decisive review is CHANGES_REQUESTED, if
 * any. A changes-requested review from ANY user — not only the trusted
 * approver — blocks the QA gate and auto-merge, even while another trusted
 * approval stands. A DISMISSED latest review needs no special case here: it
 * removes that reviewer's approval entirely, so the trusted-approval
 * requirement below fails without it.
 */
export function findBlockingChangesRequested(reviews) {
  return (
    latestDecisiveReviews(reviews).find(
      (review) => review?.state === "CHANGES_REQUESTED",
    ) ?? null
  );
}

/**
 * Pure attestation evaluation.
 * @param {{body?: string|null, headSha?: string|null, eventName?: string|null,
 *          reviews?: Array|null, prAuthor?: string|null,
 *          fileExists?: (rel: string) => boolean}} input
 */
export function evaluateIndependentQa(input = {}) {
  const eventName = input.eventName ?? null;

  if (eventName !== "pull_request" && eventName !== "pull_request_review") {
    const exists =
      input.fileExists ?? ((rel) => existsSync(path.join(REPO_ROOT, rel)));
    const missing = REQUIRED_DOCS.filter((rel) => !exists(rel));
    if (missing.length > 0) {
      return {
        ok: false,
        mode: "static",
        why: `required documentation missing: ${missing.join(", ")}`,
      };
    }
    return {
      ok: false,
      mode: "static",
      why: "non-PR documentation checks passed, but no authenticated independent QA exists",
    };
  }

  const body = input.body;
  const headSha = input.headSha;
  if (typeof body !== "string" || body.trim() === "") {
    return {
      ok: false,
      mode: "pr",
      why: "PR body missing; independent QA attestation not found",
    };
  }
  const section = extractSection(body, "Independent QA");
  if (section === null) {
    return {
      ok: false,
      mode: "pr",
      why: 'PR body has no "## Independent QA" section',
    };
  }

  const reviewer = /(?:^|\n)\s*[-*]\s*Reviewer\s*:\s*(\S[^\n]*)/i.exec(section);
  if (!reviewer)
    return {
      ok: false,
      mode: "pr",
      why: 'attestation missing "- Reviewer:" line',
    };

  const verdict = /(?:^|\n)\s*[-*]\s*Verdict\s*:\s*(\w+)/i.exec(section);
  if (!verdict)
    return {
      ok: false,
      mode: "pr",
      why: 'attestation missing "- Verdict:" line',
    };
  if (!/^pass(ed)?$/i.test(verdict[1])) {
    return {
      ok: false,
      mode: "pr",
      why: `attestation verdict is "${verdict[1]}", not PASS`,
    };
  }

  const commit = /(?:^|\n)\s*[-*]\s*Commit\s*:\s*([0-9a-f]{7,40})/i.exec(
    section,
  );
  if (!commit)
    return {
      ok: false,
      mode: "pr",
      why: 'attestation missing "- Commit: <sha>" line',
    };
  if (typeof headSha !== "string" || headSha.length < 7) {
    return {
      ok: false,
      mode: "pr",
      why: "head SHA unavailable; cannot verify attestation freshness",
    };
  }
  const reviewed = commit[1].toLowerCase();
  if (!headSha.toLowerCase().startsWith(reviewed)) {
    return {
      ok: false,
      mode: "pr",
      why: `stale attestation: reviewed ${reviewed} but head is ${headSha.slice(0, 7)} — re-run independent QA on the current commit`,
    };
  }

  const reviewerLine = reviewer[1].trim();
  const reviews = input.reviews;
  if (!Array.isArray(reviews)) {
    return {
      ok: false,
      mode: "pr",
      reviewer: reviewerLine,
      reviewedCommit: reviewed,
      why: "PR body is author-editable; no authenticated GitHub review evidence was supplied",
    };
  }

  const author = (input.prAuthor ?? "").toLowerCase();
  const selfQaException =
    author === QA_SELF_APPROVAL_LOGIN.toLowerCase() &&
    hasIndependentQaSessionLine(body);

  // Cross-reviewer revocation: the LATEST decisive review of ANY reviewer
  // being CHANGES_REQUESTED blocks the gate even while a trusted approval
  // stands. (A DISMISSED latest review of the approving reviewer is caught by
  // the per-reviewer "latest wins" approval search below — the dismissal
  // removes the approval itself.)
  const blocking = findBlockingChangesRequested(reviews);
  if (blocking) {
    return {
      ok: false,
      mode: "pr",
      reviewer: reviewerLine,
      reviewedCommit: reviewed,
      why: `latest decisive review by ${blocking.user?.login ?? "unknown"} is CHANGES_REQUESTED — a changes-requested review from any reviewer blocks independent QA even when another trusted approval stands`,
    };
  }

  const approval = latestDecisiveReviews(reviews).find((review) => {
    const login = review.user.login.toLowerCase();
    if (
      review.state !== "APPROVED" ||
      review.commit_id?.toLowerCase() !== headSha.toLowerCase() ||
      reviewerLine.split(/\s+/)[0].toLowerCase() !== login
    ) {
      return false;
    }
    // Trusted-reviewer allowlist: a random approver — even one named in the
    // author-editable PR body — never satisfies the gate.
    if (!isTrustedQaReviewer(login)) return false;
    if (login !== author) return true;
    // Interim exception: only the QA bot may self-approve, and only when the
    // attestation records an independent QA session on this exact commit.
    return login === QA_SELF_APPROVAL_LOGIN.toLowerCase() && selfQaException;
  });
  if (!approval) {
    const namedTrusted = isTrustedQaReviewer(
      reviewerLine.split(/\s+/)[0],
    );
    return {
      ok: false,
      mode: "pr",
      reviewer: reviewerLine,
      reviewedCommit: reviewed,
      why: namedTrusted
        ? "no authenticated APPROVED GitHub review on the exact head commit by a trusted QA reviewer distinct from the PR author (self-approval is blocked unless the documented interim exception applies)"
        : "no authenticated APPROVED GitHub review on the exact head commit by a reviewer in TRUSTED_QA_REVIEWERS — approvers outside the allowlist never satisfy the gate, even when named in the PR body",
    };
  }

  return {
    ok: true,
    mode: "pr",
    reviewer: reviewerLine,
    authenticatedReviewer: approval.user.login,
    reviewedCommit: reviewed,
    why: "verified by authenticated GitHub APPROVED review on the exact head commit",
  };
}

/**
 * Fetch ALL review pages for a PR (fail-closed bounded pagination). A review
 * beyond the first page — e.g. a dismissal or changes-requested that revokes
 * an approval — must never be invisible to the gate. Fetch is injectable for
 * tests; HTTP errors and a hit pagination cap throw (callers fail closed).
 */
export async function fetchReviewEvidence(env, fetchImpl = fetch) {
  let payload = null;
  if (env.GITHUB_EVENT_PATH && existsSync(env.GITHUB_EVENT_PATH)) {
    payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  }
  const pr = payload?.pull_request ?? null;
  const repo = env.GITHUB_REPOSITORY ?? payload?.repository?.full_name ?? null;
  const prNumber = env.PR_NUMBER ?? pr?.number ?? null;
  const prAuthor = env.PR_AUTHOR ?? pr?.user?.login ?? null;
  const body = env.PR_BODY ?? pr?.body ?? null;
  const headSha = env.HEAD_SHA ?? pr?.head?.sha ?? null;
  if (!repo || !prNumber) {
    return { reviews: null, prAuthor, body, headSha };
  }
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "essex-collections-independent-qa",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const token = env.GITHUB_TOKEN ?? env.GH_TOKEN ?? null;
  if (token) headers.Authorization = `Bearer ${token}`;
  const reviews = await collectPages(async (page) => {
    const response = await fetchImpl(
      `https://api.github.com/repos/${repo}/pulls/${prNumber}/reviews?per_page=${PER_PAGE}&page=${page}`,
      { headers },
    );
    if (!response.ok) {
      throw new Error(`GitHub reviews API returned HTTP ${response.status}`);
    }
    return response.json();
  });
  return { reviews, prAuthor, body, headSha };
}

async function main() {
  const eventName = process.env.GITHUB_EVENT_NAME ?? null;
  let report;
  try {
    const evidence =
      eventName === "pull_request" || eventName === "pull_request_review"
        ? await fetchReviewEvidence(process.env)
        : { reviews: null, prAuthor: null, body: process.env.PR_BODY ?? null, headSha: process.env.HEAD_SHA ?? null };
    report = evaluateIndependentQa({
      body: evidence.body,
      headSha: evidence.headSha,
      eventName,
      reviews: evidence.reviews,
      prAuthor: evidence.prAuthor,
    });
  } catch (error) {
    report = {
      ok: false,
      mode: "pr",
      why: `could not verify authenticated review evidence: ${error.message}`,
    };
  }
  console.log(
    `independent-qa: ok=${report.ok} mode=${report.mode} — ${report.why ?? "verified"}`,
  );
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
