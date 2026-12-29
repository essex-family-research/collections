#!/usr/bin/env node
/**
 * Deterministic secret/boundary scan of a git diff.
 *
 * Runs in the security-review gate. Scans ADDED lines of code-like files for
 * secret-shaped values and forbidden delivery-boundary constructs. Findings
 * are reported with the matched value MASKED — the scanner never echoes a
 * potential secret into logs.
 *
 * Usage:
 *   node scripts/ci/security-scan.mjs --base origin/main --head HEAD
 * Exit 0 = clean; exit 1 = findings (blocks merge via quality-gate).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUnifiedDiff } from './classify-risk.mjs';

export const SECRET_PATTERNS = Object.freeze([
  { id: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { id: 'github-pat', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { id: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'private-key-block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  {
    id: 'hardcoded-credential',
    re: /\b(?:api[_-]?key|apikey|secret|token|password|passwd)\b\s*[:=]\s*['"][^'"\s]{16,}['"]/i,
  },
]);

export const BOUNDARY_PATTERNS = Object.freeze([
  { id: 'pull-request-target', re: /\bpull_request_target\b/ },
]);

// Docs and fixtures may legitimately quote examples; they are not executed.
const SCAN_EXCLUDE = [/^tests\/fixtures\//, /\.md$/, /^docs\//];

function excluded(relPath) {
  return SCAN_EXCLUDE.some((re) => re.test(relPath));
}

export function mask(value) {
  if (typeof value !== 'string' || value.length === 0) return '[empty]';
  if (value.length <= 8) return '*'.repeat(value.length);
  return `${value.slice(0, 4)}…[${value.length} chars]`;
}

/**
 * Pure scan over parsed diff files.
 * @param {Array<{path: string, status: string, added: string[], removed: string[]}>} files
 */
export function scanChanges(files) {
  const findings = [];
  for (const file of files) {
    const rel = String(file.path ?? '');
    // Sensitive filenames are findings by themselves (except templates).
    if (/(^|\/)\.env(\.|$)/.test(rel) && !/\.example$|\.sample$/.test(rel)) {
      findings.push({ id: 'sensitive-file', path: rel, detail: 'environment file added/modified' });
    }
    if (/\.(pem|key)$/.test(rel)) {
      findings.push({ id: 'sensitive-file', path: rel, detail: 'key material file added/modified' });
    }
    if (excluded(rel)) continue;

    const isWorkflow = rel.startsWith('.github/workflows/');
    (file.added ?? []).forEach((line, index) => {
      for (const { id, re } of SECRET_PATTERNS) {
        const match = re.exec(line);
        if (match) {
          findings.push({ id, path: rel, line: index + 1, detail: `matched ${id}: ${mask(match[0])}` });
        }
      }
      if (isWorkflow) {
        for (const { id, re } of BOUNDARY_PATTERNS) {
          if (re.test(line)) {
            findings.push({ id, path: rel, line: index + 1, detail: `forbidden workflow construct: ${id}` });
          }
        }
      }
    });
  }
  return findings;
}

function gitDiff(base, head) {
  return execFileSync('git', ['diff', '--find-renames', '--unified=0', '--no-color', `${base}...${head}`], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function parseArgs(argv) {
  const args = { base: null, head: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base') args.base = argv[++i];
    else if (argv[i] === '--head') args.head = argv[++i];
    else if (argv[i] === '--help' || argv[i] === '-h') args.help = true;
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return args;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`security-scan: ${err.message}`);
    process.exit(1);
  }
  if (args.help) {
    console.log('security-scan.mjs --base <ref> --head <ref>');
    process.exit(0);
  }
  if (!args.base || !args.head) {
    console.error('security-scan: --base and --head are required');
    process.exit(1);
  }

  try {
    const files = parseUnifiedDiff(gitDiff(args.base, args.head));
    const findings = scanChanges(files);
    if (findings.length === 0) {
      console.log(`security-scan: clean (${files.length} changed files scanned)`);
      process.exit(0);
    }
    console.error(`security-scan: ${findings.length} finding(s):`);
    for (const finding of findings) {
      console.error(`  - [${finding.id}] ${finding.path}${finding.line ? `:${finding.line}` : ''} — ${finding.detail}`);
    }
    console.log(JSON.stringify({ schema: 'essex-collections.security-scan.v1', ok: false, findings }, null, 2));
    process.exit(1);
  } catch (err) {
    // Fail closed: scan errors block merge.
    console.error(`security-scan: error: ${err.message}`);
    process.exit(1);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
