import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUnifiedDiff } from '../../scripts/ci/classify-risk.mjs';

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
  assert.equal(files.length, 4);

  const [modified, added, renamed, binary] = files;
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

  // Binary diffs have no ---/+++ headers; they must still be classified.
  assert.equal(binary.path, 'img.png');
  assert.equal(binary.status, 'M');
  assert.deepEqual(binary.added, []);
  assert.deepEqual(binary.removed, []);
});

test('parseUnifiedDiff tolerates empty input', () => {
  assert.deepEqual(parseUnifiedDiff(''), []);
  assert.deepEqual(parseUnifiedDiff(undefined), []);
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
    assert.ok(result.gates.install === true && result.gates.e2e === true);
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
    assert.match(output, /gate_securityReview=true/);
    assert.match(output, /gate_rollbackReadiness=true/);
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
