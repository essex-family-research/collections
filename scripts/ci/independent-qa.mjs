#!/usr/bin/env node
/**
 * Independent QA gate verifier.
 *
 * For High/Critical changes the quality matrix requires independent QA. Since
 * GitHub Actions cannot authenticate an independent Muse reviewer. The PR
 * body is author-editable, so even a fresh PASS attestation is untrusted and
 * must NOT satisfy a required QA gate. A protected reviewer identity / trusted
 * external attestation is needed before High/Critical changes can merge.
 *
 * Required PR-body format:
 *
 *   ## Independent QA
 *   - Reviewer: <name/model>
 *   - Verdict: PASS
 *   - Commit: <full or short sha of the reviewed head>
 *   - Findings: none (or list)
 *
 * For non-PR events (manual dispatch / nightly) there is no PR body; static
 * document checks are performed but cannot substitute for independent QA.
 *
 * Inputs (env): PR_BODY, HEAD_SHA, GITHUB_EVENT_NAME.
 * Exit 0 = verified; exit 1 = blocked.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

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
 * Pure attestation evaluation.
 * @param {{body?: string|null, headSha?: string|null, eventName?: string|null,
 *          fileExists?: (rel: string) => boolean}} input
 */
export function evaluateIndependentQa(input = {}) {
  const eventName = input.eventName ?? null;

  if (eventName !== "pull_request") {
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

  return {
    ok: false,
    mode: "pr",
    reviewer: reviewer[1].trim(),
    reviewedCommit: reviewed,
    why: "PR body is author-editable; no authenticated independent reviewer attestation is configured",
  };
}

function main() {
  const eventName = process.env.GITHUB_EVENT_NAME ?? null;
  const body = process.env.PR_BODY ?? null;
  const headSha = process.env.HEAD_SHA ?? null;

  const report = evaluateIndependentQa({ body, headSha, eventName });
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
