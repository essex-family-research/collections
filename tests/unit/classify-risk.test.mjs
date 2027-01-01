import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUnifiedDiff } from '../../scripts/ci/classify-risk.mjs';
import { classifyChange } from '../../scripts/ci/risk-engine.mjs';

const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const cli = path.join(repoRoot, 'scripts', 'ci', 'classify-risk.mjs');
const fixtureDir = path.join(repoRoot, 'tests', 'fixtures', 'diff');

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

// ---------------------------------------------------------------------------
// git diff parsing
// ---------------------------------------------------------------------------

const SAMPLE_DIFF = [
  'diff --git a/src/pages/index.astro b/src/pages/index.astro',
  'index 1111111..2222222 100644',
  '--- a/src/pages/index.astro',
  '+++ b/src/pages/index.astro',
  '@@ -10,0 +11,2 @@',
  '+new line one',
  '+new line two',
  '@@ -20 +21 @@',
  '-old line',
  '+replacement',
  'diff --git a/src/styles/new.css b/src/styles/new.css',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/src/styles/new.css',
  '@@ -0,0 +1,2 @@',
  '+.a {}',
  '+.b {}',
  'diff --git a/docs/old.md b/docs/new.md',
  'similarity index 90%',
  'rename from docs/old.md',
  'rename to docs/new.md',
  'index 4444444..5555555 100644',
  '--- a/docs/old.md',
  '+++ b/docs/new.md',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  'diff --git a/img.png b/img.png',
  'index 6666666..7777777 100644',
  'Binary files a/img.png and b/img.png differ',
  '',
].join('\n');

test('parseUnifiedDiff extracts modification, addition, rename, and binary files', () => {
  const files = parseUnifiedDiff(SAMPLE_DIFF);
  assert.equal(files.length, 5);

  const [modified, added, renamed, renamedOld, binary] = files;
  assert.equal(modified.path, 'src/pages/index.astro');
  assert.equal(modified.status, 'M');
  assert.deepEqual(modified.added, ['new line one', 'new line two', 'replacement']);
  assert.deepEqual(modified.removed, ['old line']);

  assert.equal(added.path, 'src/styles/new.css');
  assert.equal(added.status, 'A');
  assert.deepEqual(added.added, ['.a {}', '.b {}']);
  assert.deepEqual(added.removed, []);

  assert.equal(renamed.path, 'docs/new.md');
  assert.equal(renamed.status, 'R');
  assert.deepEqual(renamed.added, ['new']);
  assert.deepEqual(renamed.removed, ['old']);

  // The rename's OLD path is routed through classification as well.
  assert.equal(renamedOld.path, 'docs/old.md');
  assert.equal(renamedOld.status, 'R');
  assert.deepEqual(renamedOld.added, []);
  assert.deepEqual(renamedOld.removed, []);

  // Binary diffs have no ---/+++ headers; they must still be classified.
  assert.equal(binary.path, 'img.png');
  assert.equal(binary.status, 'M');
  assert.deepEqual(binary.added, []);
  assert.deepEqual(binary.removed, []);
});

// ---------------------------------------------------------------------------
// Rename/copy bypass: moving a Critical file AWAY must stay Critical
// ---------------------------------------------------------------------------

/** Pure rename (100% similarity): no ---/+++ lines, only rename headers. */
const RENAME_WORKFLOW_DIFF = [
  'diff --git a/.github/workflows/ci.yml b/docs/ci-workflow-backup.md',
  'similarity index 100%',
  'rename from .github/workflows/ci.yml',
  'rename to docs/ci-workflow-backup.md',
  'index 1111111..1111111 100644',
  '',
].join('\n');

/** Rename with content changes: ---/+++ headers carry both paths. */
const RENAME_CONFIG_DIFF = [
  'diff --git a/cloudflare.config.ts b/docs/cloudflare-config-notes.md',
  'similarity index 85%',
  'rename from cloudflare.config.ts',
  'rename to docs/cloudflare-config-notes.md',
  'index 2222222..3333333 100644',
  '--- a/cloudflare.config.ts',
  '+++ b/docs/cloudflare-config-notes.md',
  '@@ -1 +1 @@',
  '-name: "collections"',
  '+name: "collections" (copied for reference)',
  '',
].join('\n');

/** Copy: `copy from` is the old path that must be classified. */
const COPY_SECRETS_CONFIG_DIFF = [
  'diff --git a/cloudflare.config.ts b/docs/cloudflare.example.ts',
  'copy from cloudflare.config.ts',
  'copy to docs/cloudflare.example.ts',
  'index 2222222..4444444 100644',
  '',
].join('\n');

test('renaming a workflow file away still classifies Critical and runs security checks', () => {
  const files = parseUnifiedDiff(RENAME_WORKFLOW_DIFF);
  assert.deepEqual(
    files.map((f) => f.path).sort(),
    ['.github/workflows/ci.yml', 'docs/ci-workflow-backup.md'],
  );
  const result = classifyChange({ files });
  assert.equal(result.deterministicLevel, 'critical');
  assert.equal(result.riskLevel, 'critical');
  assert.equal(result.gates.securityReview, true);
  assert.ok(result.reasons.some((r) => r.path === '.github/workflows/ci.yml'));
});

test('renaming cloudflare.config.ts away still classifies Critical and runs security checks', () => {
  const files = parseUnifiedDiff(RENAME_CONFIG_DIFF);
  assert.deepEqual(
    files.map((f) => f.path).sort(),
    ['cloudflare.config.ts', 'docs/cloudflare-config-notes.md'],
  );
  const result = classifyChange({ files });
  assert.equal(result.riskLevel, 'critical');
  assert.equal(result.gates.securityReview, true);
});

test('copying cloudflare.config.ts to a docs path still classifies Critical', () => {
  const files = parseUnifiedDiff(COPY_SECRETS_CONFIG_DIFF);
  assert.deepEqual(
    files.map((f) => f.path).sort(),
    ['cloudflare.config.ts', 'docs/cloudflare.example.ts'],
  );
  assert.equal(files.find((f) => f.path === 'cloudflare.config.ts').status, 'C');
  const result = classifyChange({ files });
  assert.equal(result.riskLevel, 'critical');
  assert.equal(result.gates.securityReview, true);
});

test('a rename of a non-policy file classifies both paths independently', () => {
  // docs → docs stays Low: routing the old path must not invent risk.
  const files = parseUnifiedDiff(
    [
      'diff --git a/docs/old.md b/docs/new.md',
      'rename from docs/old.md',
      'rename to docs/new.md',
      '',
    ].join('\n'),
  );
  const result = classifyChange({ files });
  assert.equal(result.riskLevel, 'low');
});

test('parseUnifiedDiff tolerates empty input', () => {
  assert.deepEqual(parseUnifiedDiff(''), []);
  assert.deepEqual(parseUnifiedDiff(undefined), []);
});

// ---------------------------------------------------------------------------
// Path spoofing: hunk CONTENT that looks like a ---/+++ header must never
// overwrite the parsed path (round-4 CRITICAL finding).
// ---------------------------------------------------------------------------

/**
 * An added line whose CONTENT is `++ b/docs/notes.md` renders in the diff as
 * `+++ b/docs/notes.md`. Without the first-@@ header boundary that line would
 * overwrite the real path and misclassify an auth-route edit as a docs edit.
 */
const ADDED_PATH_SPOOF_DIFF = [
  'diff --git a/src/pages/api/auth.ts b/src/pages/api/auth.ts',
  'index 1111111..2222222 100644',
  '--- a/src/pages/api/auth.ts',
  '+++ b/src/pages/api/auth.ts',
  '@@ -1 +1,2 @@',
  '-export const GET = null;',
  '+const session = getCurrentUser();',
  '+++ b/docs/notes.md', // content: `++ b/docs/notes.md` (added-line prefix + content)
  '',
].join('\n');

/**
 * A removed line whose CONTENT is `-- a/docs/notes.md` renders as
 * `--- a/docs/notes.md`. For a deletion (`+++ /dev/null`) that line would
 * overwrite oldPath, which is the fallback path for the deleted file.
 */
const REMOVED_PATH_SPOOF_DIFF = [
  'diff --git a/src/pages/api/auth.ts b/src/pages/api/auth.ts',
  'deleted file mode 100644',
  'index 1111111..0000000',
  '--- a/src/pages/api/auth.ts',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '--- a/docs/notes.md', // content: `-- a/docs/notes.md` (removed-line prefix + content)
  '',
].join('\n');

test('added content `++ b/...` cannot spoof the path away from an auth file', () => {
  const files = parseUnifiedDiff(ADDED_PATH_SPOOF_DIFF);
  assert.equal(files.length, 1);
  assert.equal(files[0].path, 'src/pages/api/auth.ts', 'path spoofed by hunk content');
  assert.ok(files[0].added.includes('++ b/docs/notes.md'));
  assert.ok(
    !files.some((f) => f.path === 'docs/notes.md'),
    'the spoofed docs path must not appear as a changed file',
  );
  const result = classifyChange({ files });
  assert.equal(result.riskLevel, 'high', 'auth-route edit must stay High');
  assert.equal(result.gates.securityReview, true);
});

test('removed content `-- a/...` cannot spoof the deleted file path', () => {
  const files = parseUnifiedDiff(REMOVED_PATH_SPOOF_DIFF);
  assert.equal(files.length, 1);
  assert.equal(files[0].path, 'src/pages/api/auth.ts', 'path spoofed by hunk content');
  assert.equal(files[0].status, 'D');
  assert.ok(files[0].removed.includes('-- a/docs/notes.md'));
  assert.ok(
    !files.some((f) => f.path === 'docs/notes.md'),
    'the spoofed docs path must not appear as a changed file',
  );
  const result = classifyChange({ files });
  assert.equal(result.riskLevel, 'high', 'deleted auth route must stay High');
  assert.equal(result.gates.securityReview, true);
});

// ---------------------------------------------------------------------------
// CLI behavior (fail-closed contract used by the quality gate)
// ---------------------------------------------------------------------------

test('CLI classifies a fixture and writes the JSON result', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'classify-'));
  try {
    const outFile = path.join(tmp, 'risk.json');
    const res = runCli(['--fixture', path.join(fixtureDir, 'css-only.json'), '--out', outFile]);
    assert.equal(res.status, 0, res.stderr);
    const result = JSON.parse(readFileSync(outFile, 'utf8'));
    assert.equal(result.schema, 'essex-collections.risk.v1');
    assert.equal(result.riskLevel, 'low');
  assert.equal(result.riskLevel, "low");
    assert.equal(result.gates.securityAudit, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI exits non-zero when git refs are invalid (fail closed)', () => {
  const res = runCli(['--base', 'ref/does-not-exist', '--head', 'HEAD']);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /classify-risk: error/);
});

test('CLI exits non-zero when required args are missing', () => {
  const res = runCli([]);
  assert.notEqual(res.status, 0);
});

test('CLI writes GitHub Actions outputs with per-gate booleans', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'classify-'));
  try {
    const outFile = path.join(tmp, 'gh_output');
    writeFileSync(outFile, '');
    const res = runCli(
      ['--fixture', path.join(fixtureDir, 'workflow-edit.json'), '--out', path.join(tmp, 'risk.json'), '--github-output'],
      { GITHUB_OUTPUT: outFile },
    );
    assert.equal(res.status, 0, res.stderr);
    const output = readFileSync(outFile, 'utf8');
    assert.match(output, /risk_level=critical/);
    assert.match(output, /gate_install=true/);
    assert.match(output, /gate_unitTests=true/);
    assert.match(output, /gate_build=false/);
    assert.match(output, /gate_securityReview=true/);
    assert.match(output, /gate_rollbackReadiness=false/);
    assert.match(output, /gate_integrationTests=false/);
    const matrix = JSON.parse(/^matrix=(.+)$/m.exec(output)[1]);
    assert.ok(Array.isArray(matrix.diffFiles));
    assert.ok(matrix.diffFiles.length > 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI --all-gates forces the Full CI Suite regardless of risk level', () => {
  const res = runCli(['--fixture', path.join(fixtureDir, 'css-only.json'), '--all-gates']);
  assert.equal(res.status, 0, res.stderr);
  const result = JSON.parse(res.stdout);
  assert.equal(result.riskLevel, 'low'); // level unchanged...
  assert.equal(result.fullCiSuite, true); // ...but every gate is required
  assert.equal(result.allGatesForced, true);
  for (const value of Object.values(result.gates)) assert.equal(value, true);
  assert.equal(result.scopes.e2e, 'full');
});

test('CLI clamps --ai-level so it can only escalate', () => {
  const lower = runCli(['--fixture', path.join(fixtureDir, 'workflow-edit.json'), '--ai-level', 'low']);
  assert.equal(lower.status, 0, lower.stderr);
  assert.equal(JSON.parse(lower.stdout).riskLevel, 'critical');

  const raise = runCli(['--fixture', path.join(fixtureDir, 'css-only.json'), '--ai-level', 'medium']);
  assert.equal(raise.status, 0, raise.stderr);
  const raised = JSON.parse(raise.stdout);
  assert.equal(raised.deterministicLevel, 'low');
  assert.equal(raised.riskLevel, 'medium');
});
