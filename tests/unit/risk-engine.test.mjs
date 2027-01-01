import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  classifyChange,
  gatesFor,
  validateGates,
  maxLevel,
  pathLevel,
  MANDATORY_GATES,
  GATE_KEYS,
  LEVELS,
  RANK,
} from '../../scripts/ci/risk-engine.mjs';

const loadFixture = (name) =>
  JSON.parse(readFileSync(new URL(`../fixtures/diff/${name}.json`, import.meta.url), 'utf8'));

// ---------------------------------------------------------------------------
// Spec: risk-classification — classify from actual diff content
// ---------------------------------------------------------------------------

test('css-only presentation change is Low', () => {
  const result = classifyChange(loadFixture('css-only'));
  assert.equal(result.riskLevel, 'low');
  assert.equal(result.deterministicLevel, 'low');
  assert.equal(result.gates.install, false);
  assert.equal(result.gates.build, true);
  assert.equal(result.gates.e2e, false);
  assert.equal(result.gates.visualQa, true);
  // CSS-only changes do not run backend or database tests.
  assert.equal(result.gates.securityAudit, false);
  assert.equal(result.gates.unitTests, false);
  assert.equal(result.gates.dependencyIntegrity, false);
  assert.ok(validateGates(result.riskLevel, result.gates), 'low gates cover mandatory floor');
});

test('client logic component change is Medium', () => {
  const result = classifyChange(loadFixture('component-logic'));
  assert.equal(result.riskLevel, 'medium');
  assert.equal(result.gates.typecheck, true);
  assert.equal(result.gates.unitTests, true);
  assert.ok(validateGates(result.riskLevel, result.gates));
});

test('API route change is at least High', () => {
  const result = classifyChange(loadFixture('api-route'));
  assert.ok(RANK[result.riskLevel] >= RANK.high, `expected >= high, got ${result.riskLevel}`);
  assert.equal(result.gates.dependencyIntegrity, false);
  assert.equal(result.gates.securityAudit, false);
  assert.equal(result.gates.bundleValidation, true);
  assert.equal(result.gates.integrationTests, true);
  assert.equal(result.gates.securityReview, false);
  assert.ok(validateGates(result.riskLevel, result.gates));
});

test('dependency change (package.json) is at least High', () => {
  const result = classifyChange(loadFixture('dependency-change'));
  assert.ok(RANK[result.riskLevel] >= RANK.high);
});

test('workflow edit is Critical and requires policy checks without unrelated database tests', () => {
  const result = classifyChange(loadFixture('workflow-edit'));
  assert.equal(result.riskLevel, 'critical');
  assert.equal(result.fullCiSuite, false);
  assert.equal(result.gates.independentQa, undefined);
  assert.equal(result.gates.securityReview, true);
  assert.equal(result.gates.integrationTests, false);
  assert.equal(result.gates.install, true);
  assert.equal(result.gates.unitTests, true);
  assert.equal(result.gates.build, false);
  for (const key of MANDATORY_GATES.critical) {
    assert.equal(result.gates[key], true, `critical gate ${key} must be required`);
  }
});

test('Critical frontend impact does not select database integration or full E2E', () => {
  const result = classifyChange({
    files: [{
      path: 'src/components/Menubar.astro',
      status: 'M',
      added: ['// policy-manifest mention must not turn a frontend edit into DB impact'],
      removed: ['<nav>'],
    }],
  });
  assert.equal(result.riskLevel, 'critical');
  assert.equal(result.gates.integrationTests, false);
  assert.equal(result.fullCiSuite, false);
  assert.equal(result.scopes.e2e, 'targeted');
  assert.equal(result.gates.unitTests, true);
  assert.equal(result.gates.typecheck, true);
});

test('dependency changes select tests, audit and build without database integration', () => {
  const result = classifyChange(loadFixture('dependency-change'));
  assert.equal(result.gates.unitTests, true);
  assert.equal(result.gates.securityAudit, true);
  assert.equal(result.gates.build, true);
  assert.equal(result.gates.integrationTests, false);
});

test('pinned design-system manifests are known frontend impact, not unknown database scope', () => {
  const result = classifyChange({
    files: [
      { path: 'design-system.lock.json', status: 'M', added: ['"version": "1.0.0"'] },
      { path: 'scripts/check-design-system.mjs', status: 'M', added: ['export const version = "1.0.0";'] },
      { path: 'src/generated/design-system/manifest.json', status: 'M', added: ['{"version":"1.0.0"}'] },
      { path: 'src/generated/design-system/menubar.mjs', status: 'M', added: ['// retain the host-provided session display state'] },
      { path: 'src/generated/design-system/menubar.css', status: 'M', added: ['.menu { display: flex; }'] },
    ],
  });
  assert.equal(result.fullCiSuite, false);
  assert.equal(result.gates.integrationTests, false);
  assert.equal(result.gates.unitTests, true);
  assert.equal(result.gates.build, true);
  assert.equal(result.gates.visualQa, true);
});

test('a frontend Session label does not imply authentication or database impact', () => {
  const result = classifyChange({
    files: [{
      path: 'src/components/Menubar.astro',
      status: 'M',
      added: ['<p class="kicker">Session</p>'],
      removed: ['<p class="kicker">Account</p>'],
    }],
  });
  assert.equal(result.gates.integrationTests, false);
  assert.equal(result.gates.securityReview, false);
  assert.equal(result.gates.visualQa, true);
  assert.equal(result.gates.e2e, true);
});

test('Critical application change does not wait for independent QA', () => {
  const result = classifyChange(loadFixture('single-line-auth'));
  assert.equal(result.riskLevel, 'critical');
  assert.equal(result.gates.securityReview, true);
  assert.equal(result.gates.integrationTests, true);
});

test('single-line authorization change is Critical even on a component path', () => {
  const result = classifyChange(loadFixture('single-line-auth'));
  assert.equal(result.riskLevel, 'critical');
  assert.ok(result.reasons.some((r) => r.rule.includes('critical-content') || r.why.includes('content=critical')));
});

test('CSS + authorization mix is not Low', () => {
  const result = classifyChange(loadFixture('css-plus-auth'));
  assert.notEqual(result.riskLevel, 'low');
  assert.equal(result.riskLevel, 'critical');
});

test('unknown path fails closed to Critical', () => {
  const result = classifyChange(loadFixture('unknown-path'));
  assert.equal(result.riskLevel, 'critical');
  assert.ok(result.reasons.some((r) => r.rule === 'unknown-path'));
});

test('empty diff fails closed to Critical', () => {
  const result = classifyChange(loadFixture('empty'));
  assert.equal(result.riskLevel, 'critical');
  assert.ok(result.reasons.some((r) => r.rule === 'empty-diff'));
});

test('openspec change is Medium and selects openspec validation', () => {
  const result = classifyChange(loadFixture('openspec-spec'));
  assert.equal(result.riskLevel, 'medium');
  assert.equal(result.flags.openspecTouched, true);
  assert.equal(result.gates.openspecValidation, true);
});

test('docs-only change is Low with cheap smoke E2E target', () => {
  const result = classifyChange(loadFixture('docs-only'));
  assert.equal(result.riskLevel, 'low');
  assert.equal(result.flags.uiTouched, false);
  assert.equal(result.scopes.e2e, 'targeted');
  assert.equal(result.scopes.e2eGrep, '@smoke');
});

// ---------------------------------------------------------------------------
// Spec: deterministic rules are a floor for AI review
// ---------------------------------------------------------------------------

test('AI cannot lower a deterministic Critical level', () => {
  const result = classifyChange({ ...loadFixture('workflow-edit'), aiLevel: 'low' });
  assert.equal(result.deterministicLevel, 'critical');
  assert.equal(result.riskLevel, 'critical');
});

test('AI may escalate a deterministic Low level', () => {
  const result = classifyChange({ ...loadFixture('css-only'), aiLevel: 'high' });
  assert.equal(result.deterministicLevel, 'low');
  assert.equal(result.riskLevel, 'high');
  assert.ok(result.reasons.some((r) => r.rule === 'ai-escalation'));
  // Risk labels do not add unrelated tests; changed impact determines scope.
  assert.equal(result.gates.securityAudit, false);
});

test('invalid AI level throws (fail closed)', () => {
  assert.throws(() => classifyChange({ files: [], aiLevel: 'everything-is-fine' }));
});

// ---------------------------------------------------------------------------
// Engine primitives
// ---------------------------------------------------------------------------

test('maxLevel takes the maximum and fails closed on bad input', () => {
  assert.equal(maxLevel('low', 'critical'), 'critical');
  assert.equal(maxLevel('medium', 'low'), 'medium');
  assert.equal(maxLevel('nonsense', 'low'), 'critical');
});

test('pathLevel fails closed for unmatched paths', () => {
  assert.equal(pathLevel('.github/workflows/ci.yml'), 'critical');
  assert.equal(pathLevel('scripts/ci/risk-engine.mjs'), 'critical');
  assert.equal(pathLevel('src/pages/api/health.ts'), 'high');
  assert.equal(pathLevel('mystery.extension'), 'critical');
  assert.equal(pathLevel('public/favicon.ico'), 'low');
});

test('gatesFor covers the mandatory floor for every level', () => {
  for (const level of LEVELS) {
    const gates = gatesFor(level, { uiTouched: false, openspecTouched: false });
    assert.ok(
      validateGates(level, gates),
      `gatesFor(${level}) must include its mandatory floor ${MANDATORY_GATES[level].join(',')}`,
    );
  }
});

test('validateGates accepts selective matrices without legacy level floors', () => {
  const tampered = gatesFor('low', {});
  tampered.e2e = false;
  assert.equal(validateGates('low', tampered), true);
  const tamperedHigh = gatesFor('high', {});
  tamperedHigh.securityAudit = false;
  assert.equal(validateGates('high', tamperedHigh), true);
});

test('mandatory floors are subsets of the full gate key set', () => {
  assert.equal(GATE_KEYS.length, 13);
  assert.deepEqual([...MANDATORY_GATES.critical], []);
  for (const level of LEVELS) {
    for (const key of MANDATORY_GATES[level]) {
      assert.ok(GATE_KEYS.includes(key), `${level} floor references unknown gate ${key}`);
    }
  }
});

test('UI-only and backend changes use targeted E2E scopes even at High risk', () => {
  const uiOnly = classifyChange(loadFixture('css-only'));
  assert.equal(uiOnly.scopes.e2eGrep, '@home');
  const backend = classifyChange(loadFixture('api-route'));
  assert.equal(backend.riskLevel, 'high');
  assert.equal(backend.scopes.e2e, 'targeted');
  assert.equal(backend.scopes.e2eGrep, '@health');
});

test('mixed UI + API change runs all E2E rather than a subset', () => {
  const result = classifyChange({
    files: [
      { path: 'src/pages/index.astro', status: 'M', added: ['  color: red;'], removed: [] },
      { path: 'src/pages/api/health.ts', status: 'M', added: ['  const x = 1;'], removed: [] },
    ],
  });
  // Mixed frontend and API impact needs the complete E2E suite.
  assert.equal(result.scopes.e2e, 'full');
  assert.equal(result.scopes.e2eGrep, null);
});
