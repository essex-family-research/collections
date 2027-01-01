import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyChecks, normalizeRollup } from '../../scripts/ci/wait-for-checks.mjs';

test('all completed successful checks => success', () => {
  const report = classifyChecks({
    check_runs: [
      { name: 'tests-passed', status: 'completed', conclusion: 'success' },
      { name: 'e2e', status: 'completed', conclusion: 'success' },
    ],
  });
  assert.equal(report.state, 'success');
  assert.equal(report.succeeded.length, 2);
  assert.equal(report.pending.length, 0);
  assert.equal(report.failed.length, 0);
});

test('pending checks keep the watcher polling', () => {
  const report = classifyChecks({
    check_runs: [
      { name: 'tests-passed', status: 'in_progress', conclusion: null },
      { name: 'build', status: 'queued', conclusion: null },
    ],
  });
  assert.equal(report.state, 'pending');
  assert.equal(report.pending.length, 2);
});

test('failed check wins over successes => failure', () => {
  const report = classifyChecks({
    check_runs: [
      { name: 'build', status: 'completed', conclusion: 'success' },
      { name: 'e2e', status: 'completed', conclusion: 'failure' },
    ],
  });
  assert.equal(report.state, 'failure');
  assert.deepEqual(report.failed.map((c) => c.name), ['e2e']);
});

test('cancelled and timed_out count as failures', () => {
  const report = classifyChecks({
    check_runs: [
      { name: 'a', status: 'completed', conclusion: 'cancelled' },
      { name: 'b', status: 'completed', conclusion: 'timed_out' },
    ],
  });
  assert.equal(report.state, 'failure');
  assert.equal(report.failed.length, 2);
});

test('skipped/neutral completed checks are terminal-ok (legit matrix skips)', () => {
  const report = classifyChecks({
    check_runs: [
      { name: 'visual-qa', status: 'completed', conclusion: 'skipped' },
      { name: 'security-audit', status: 'completed', conclusion: 'neutral' },
    ],
  });
  assert.equal(report.state, 'success');
});

test('empty payload is success only trivially (no checks yet reported)', () => {
  const report = classifyChecks({ check_runs: [] });
  assert.equal(report.state, 'success');
  assert.equal(report.total, 0);
});

test('malformed payload does not throw', () => {
  assert.equal(classifyChecks(null).state, 'success');
  assert.equal(classifyChecks({}).state, 'success');
});

test('normalizeRollup maps gh check runs (capitalized enums)', () => {
  const runs = normalizeRollup([
    { name: 'tests-passed', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { name: 'e2e', status: 'IN_PROGRESS', conclusion: null },
  ]);
  assert.equal(runs[0].status, 'completed');
  assert.equal(runs[0].conclusion, 'success');
  assert.equal(runs[1].status, 'in_progress');
  assert.equal(runs[1].conclusion, null);
});

test('normalizeRollup maps commit status contexts', () => {
  const runs = normalizeRollup([
    { context: 'ci/legacy', state: 'SUCCESS' },
    { context: 'ci/pending', state: 'PENDING' },
    { context: 'ci/bad', state: 'FAILURE' },
  ]);
  assert.equal(runs[0].conclusion, 'success');
  assert.equal(runs[1].status, 'queued');
  assert.equal(runs[1].conclusion, null);
  assert.equal(runs[2].conclusion, 'failure');
});
