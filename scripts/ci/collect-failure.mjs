#!/usr/bin/env node
/**
 * Failure collector for self-healing.
 *
 * Gathers which workflow/job/step failed on a Pull Request, pulls a bounded
 * tail of the failed-step logs, and heuristically classifies the root cause
 * (code / test / infrastructure / policy). Used by Muse to decide the fix
 * strategy BEFORE touching code — never to blindly rerun.
 *
 * Usage:
 *   node scripts/ci/collect-failure.mjs --pr <n> [--repo o/r] [--log-chars 4000]
 *
 * Exit codes: 0 = no failures found; 1 = failures collected; 3 = usage/API error.
 * Never prints whole logs — only bounded tails, and never secret-shaped lines.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SECRET_LINE = /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|xox[baprs]-[A-Za-z0-9-]+)/;

export function redact(text) {
  return String(text)
    .split('\n')
    .map((line) => (SECRET_LINE.test(line) ? '    [redacted: secret-shaped line removed]' : line))
    .join('\n');
}

export function tail(text, maxChars) {
  const s = String(text);
  if (s.length <= maxChars) return s;
  return `…[truncated ${s.length - maxChars} chars]\n` + s.slice(-maxChars);
}

const PATTERNS = [
  { cause: 'infrastructure', re: /\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network timeout|socket hang up|502 Bad Gateway|503 Service|rate limit|HTTP 429|EACCES|killed)\b/i },
  { cause: 'infrastructure', re: /\bnpm ERR! network\b/i },
  { cause: 'flaky-candidate', re: /\b(timing out? after|intermittent|retry|Test timeout|Exceeded timeout of)\b/i },
  { cause: 'test', re: /\b(assertion failed|AssertionError|expected .* to (be|equal|match)|Received:|✓ .* failed|not ok \d|toHaveScreenshot|Error: expect)\b/ },
  { cause: 'test', re: /\b(\d+ failed|failing tests?:|\d+\)\s+.*test)\b/i },
  { cause: 'code', re: /\b(error TS\d+|TypeError|ReferenceError|SyntaxError|Cannot find module|is not a function|UnhandledPromiseRejection|ELIFECYCLE|exit code 1)\b/ },
  { cause: 'code', re: /\b(npm ERR!|astro: error|vite: error|Build failed|Failed to compile)\b/i },
  { cause: 'policy', re: /\b(policy-integrity|matrix-below-floor|security-scan: \d+ finding|classify-risk: error|independent-qa: ok=false|lockfile integrity)\b/ },
];

export function classifyRootCause(text) {
  const s = String(text ?? '');
  const hits = [];
  for (const { cause, re } of PATTERNS) {
    if (re.test(s)) hits.push(cause);
  }
  if (hits.length === 0) return { cause: 'unknown', needsManualTriage: true, hits: [] };
  // Priority: infrastructure/flaky candidates explain failures that must NOT
  // be "fixed" by editing code; policy issues are never papered over.
  const priority = ['policy', 'infrastructure', 'flaky-candidate', 'test', 'code'];
  const cause = priority.find((p) => hits.includes(p)) ?? 'unknown';
  return { cause, needsManualTriage: cause === 'unknown', hits: [...new Set(hits)] };
}

function ghJson(args) {
  const out = execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(out);
}

function ghText(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

export function collectFromPullRequest({ pr, repo = null, logChars = 4000 }) {
  const base = repo ? ['--repo', repo] : [];
  const checks = ghJson(['pr', 'checks', String(pr), '--json', 'name,state,bucket,link', ...base]);
  const failed = (checks ?? []).filter((c) => c.bucket === 'fail' || c.state === 'FAILING' || c.state === 'failure');

  const runs = ghJson(['run', 'list', '--limit', '20', '--json', 'databaseId,headSha,status,conclusion,workflowName,headBranch', ...base]);

  const failures = failed.map((check) => {
    const entry = { name: check.name, link: check.link ?? null, state: check.state ?? check.bucket, steps: [] };
    // Best-effort: pull failed-step logs from the most recent failing run on
    // this PR branch. Bounded and redacted.
    const failingRun = (runs ?? []).find((r) => r.conclusion === 'failure' || r.conclusion === 'cancelled' || r.conclusion === 'timed_out');
    if (failingRun?.databaseId) {
      try {
        const log = ghText(['run', 'view', String(failingRun.databaseId), '--log-failed', ...base]);
        entry.steps.push({ source: `run:${failingRun.databaseId} (${failingRun.workflowName})`, tail: tail(redact(log), logChars) });
      } catch (err) {
        entry.steps.push({ source: 'log-fetch', tail: `[log fetch failed: ${err.message}]` });
      }
    }
    return entry;
  });

  const combined = failures.map((f) => f.steps.map((s) => s.tail).join('\n')).join('\n');
  const rootCause = classifyRootCause(combined);

  return {
    schema: 'essex-collections.failure.v1',
    pr: Number(pr),
    failingChecks: failures.map((f) => ({ name: f.name, link: f.link, state: f.state })),
    rootCause,
    collectedAt: new Date().toISOString(),
  };
}

function parseArgs(argv) {
  const args = { pr: null, repo: null, logChars: 4000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pr') args.pr = argv[++i];
    else if (a === '--repo') args.repo = argv[++i];
    else if (a === '--log-chars') args.logChars = Number(argv[++i]);
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!args.help && !args.pr) throw new Error('--pr is required');
  if (!Number.isFinite(args.logChars) || args.logChars <= 0) throw new Error('--log-chars must be positive');
  return args;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`collect-failure: ${err.message}`);
    process.exit(3);
  }
  if (args.help) {
    console.log('collect-failure.mjs --pr <n> [--repo o/r] [--log-chars 4000]');
    process.exit(0);
  }
  try {
    const report = collectFromPullRequest(args);
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.failingChecks.length > 0 ? 1 : 0);
  } catch (err) {
    console.error(`collect-failure: error: ${err.message}`);
    process.exit(3);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
