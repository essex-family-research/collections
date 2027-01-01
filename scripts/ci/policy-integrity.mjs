#!/usr/bin/env node
/**
 * Delivery-policy integrity manifest.
 *
 * `.github/ci/policy-manifest.json` records SHA-256 hashes of protected files:
 * every workflow under .github/workflows/, every script under scripts/ci/, and
 * openspec/config.yaml. The manifest itself is NOT self-hashed (impossible);
 * manifest changes surface as the `policy-update` state, which classifies
 * Critical and requires owner authorization plus automated policy checks.
 *
 * States:
 *   match          working files identical to the base manifest (exit 0)
 *   bootstrap      base ref has no manifest yet (exit 0; first landing PR)
 *   policy-update   manifest changed vs base AND is self-consistent (exit 0;
 *                   flagged — such PRs are Critical and need owner authorization)
 *   invalid        manifest missing, drift vs manifest, or an unlisted
 *                   protected file (exit 1 — tampering or forgot --update)
 *
 * Hard limitation (documented in docs/ci/github-settings.md): on the GitHub
 * Free plan with a private repo there are no server-side rulesets, so this
 * check runs from the PR's own merge ref. It is a detection + evidence
 * mechanism; the independent control that can actually refuse a merge lives
 * in scripts/ci/classify-risk.mjs, which re-derives the full diff locally.
 *
 * Usage:
 *   node scripts/ci/policy-integrity.mjs [--base origin/main]
 *   node scripts/ci/policy-integrity.mjs --update
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, existsSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MANIFEST_REL = '.github/ci/policy-manifest.json';
export const POLICY_SCHEMA = 'essex-collections.policy.v1';

export function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

/** Discover protected files present in the working tree. */
export function discoverProtectedFiles(root = REPO_ROOT) {
  const found = [];
  const workflowsDir = path.join(root, '.github', 'workflows');
  if (existsSync(workflowsDir)) {
    for (const name of readdirSync(workflowsDir).sort()) {
      if (/\.(yml|yaml)$/.test(name)) found.push(path.posix.join('.github/workflows', name));
    }
  }
  const scriptsDir = path.join(root, 'scripts', 'ci');
  if (existsSync(scriptsDir)) {
    for (const name of readdirSync(scriptsDir).sort()) {
      if (name.endsWith('.mjs')) found.push(path.posix.join('scripts/ci', name));
    }
  }
  if (existsSync(path.join(root, 'openspec', 'config.yaml'))) found.push('openspec/config.yaml');
  return found;
}

export function buildManifest(hashes) {
  const files = {};
  for (const key of Object.keys(hashes).sort()) files[key] = hashes[key];
  return { schema: POLICY_SCHEMA, files };
}

export function hashWorkingFiles(paths, root = REPO_ROOT) {
  const hashes = {};
  for (const rel of paths) {
    const abs = path.join(root, rel);
    if (!existsSync(abs)) continue;
    if (!statSync(abs).isFile()) continue;
    hashes[rel] = sha256(readFileSync(abs));
  }
  return hashes;
}

/**
 * Pure evaluation of manifest consistency + base comparison.
 * @param {{baseManifest: object|null, workingManifest: object|null,
 *          currentHashes: Record<string,string>, discovered: string[]}} input
 */
export function evaluatePolicy({ baseManifest, workingManifest, currentHashes, discovered }) {
  const errors = [];
  const changed = [];

  if (!workingManifest || typeof workingManifest !== 'object' || workingManifest.schema !== POLICY_SCHEMA) {
    return { ok: false, state: 'invalid', errors: [{ code: 'manifest-missing', detail: `${MANIFEST_REL} missing or invalid` }], changed };
  }
  if (typeof workingManifest.files !== 'object' || workingManifest.files === null) {
    return { ok: false, state: 'invalid', errors: [{ code: 'manifest-missing', detail: 'manifest has no files table' }], changed };
  }

  const recorded = workingManifest.files;
  for (const [rel, hash] of Object.entries(recorded)) {
    const actual = currentHashes[rel];
    if (actual === undefined) {
      errors.push({ code: 'file-missing', detail: `protected file listed in manifest but absent: ${rel}` });
    } else if (actual !== hash) {
      errors.push({ code: 'drift', detail: `working file does not match manifest hash: ${rel}` });
    }
  }
  for (const rel of discovered) {
    if (!(rel in recorded)) {
      errors.push({ code: 'unlisted-protected-file', detail: `protected file not recorded in manifest: ${rel}` });
    }
  }
  if (errors.length > 0) return { ok: false, state: 'invalid', errors, changed };

  const baseFiles = baseManifest && typeof baseManifest === 'object' && typeof baseManifest.files === 'object' ? baseManifest.files : null;
  if (!baseFiles) {
    return { ok: true, state: 'bootstrap', errors, changed, note: 'no policy manifest at base ref yet' };
  }

  const keys = new Set([...Object.keys(baseFiles), ...Object.keys(recorded)]);
  for (const key of keys) {
    if (baseFiles[key] !== recorded[key]) changed.push(key);
  }
  if (changed.length === 0) return { ok: true, state: 'match', errors, changed };
  return {
    ok: true,
    state: 'policy-update',
    errors,
    changed: changed.sort(),
    note: 'policy files changed vs base — classify Critical, run automated policy/security checks, and require owner authorization',
  };
}

function readManifestFromGit(ref) {
  try {
    const out = execFileSync('git', ['show', `${ref}:${MANIFEST_REL}`], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(out);
  } catch {
    return null;
  }
}

function parseArgs(argv) {
  const args = { base: 'origin/main', update: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base') args.base = argv[++i];
    else if (argv[i] === '--update') args.update = true;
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
    console.error(`policy-integrity: ${err.message}`);
    process.exit(1);
  }
  if (args.help) {
    console.log('policy-integrity.mjs [--base <ref>] [--update]');
    process.exit(0);
  }

  const discovered = discoverProtectedFiles();
  const currentHashes = hashWorkingFiles(discovered);

  if (args.update) {
    const manifest = buildManifest(currentHashes);
    writeFileSync(path.join(REPO_ROOT, MANIFEST_REL), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`policy-integrity: wrote ${MANIFEST_REL} (${Object.keys(manifest.files).length} files)`);
    console.log(JSON.stringify(manifest, null, 2));
    process.exit(0);
  }

  let workingManifest = null;
  const manifestAbs = path.join(REPO_ROOT, MANIFEST_REL);
  if (existsSync(manifestAbs)) {
    try {
      workingManifest = JSON.parse(readFileSync(manifestAbs, 'utf8'));
    } catch (err) {
      console.error(`policy-integrity: manifest is not valid JSON: ${err.message}`);
      process.exit(1);
    }
  }
  const baseManifest = readManifestFromGit(args.base);

  const report = evaluatePolicy({ baseManifest, workingManifest, currentHashes, discovered });
  console.log(`policy-integrity: state=${report.state} ok=${report.ok}`);
  if (report.note) console.log(`policy-integrity: ${report.note}`);
  if (report.changed.length > 0) console.log(`policy-integrity: changed vs base: ${report.changed.join(', ')}`);
  for (const error of report.errors) console.error(`policy-integrity: ${error.code}: ${error.detail}`);
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
