import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePolicy,
  buildManifest,
  sha256,
  POLICY_SCHEMA,
} from '../../scripts/ci/policy-integrity.mjs';

const FILES = ['.github/workflows/ci.yml', 'scripts/ci/risk-engine.mjs', 'openspec/config.yaml'];
const HASHES = Object.fromEntries(FILES.map((f, i) => [f, `hash-${i}`]));

test('matching manifest at base and working tree => match', () => {
  const report = evaluatePolicy({
    baseManifest: buildManifest(HASHES),
    workingManifest: buildManifest(HASHES),
    currentHashes: HASHES,
    discovered: FILES,
  });
  assert.equal(report.ok, true);
  assert.equal(report.state, 'match');
  assert.deepEqual(report.changed, []);
});

test('missing working manifest => invalid (tamper or never generated)', () => {
  const report = evaluatePolicy({
    baseManifest: buildManifest(HASHES),
    workingManifest: null,
    currentHashes: HASHES,
    discovered: FILES,
  });
  assert.equal(report.ok, false);
  assert.equal(report.state, 'invalid');
  assert.equal(report.errors[0].code, 'manifest-missing');
});

test('working file drift vs manifest => invalid (edited without --update)', () => {
  const drifted = { ...HASHES, 'scripts/ci/risk-engine.mjs': 'tampered' };
  const report = evaluatePolicy({
    baseManifest: buildManifest(HASHES),
    workingManifest: buildManifest(HASHES),
    currentHashes: drifted,
    discovered: FILES,
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.code === 'drift' && e.detail.includes('risk-engine')));
});

test('manifest stale vs disk (file edited, manifest not regenerated) => invalid', () => {
  const edited = { ...HASHES, '.github/workflows/ci.yml': 'new-hash' };
  const report = evaluatePolicy({
    baseManifest: buildManifest(HASHES),
    workingManifest: buildManifest(HASHES),
    currentHashes: edited,
    discovered: FILES,
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.code === 'drift'));
});

test('new protected file not recorded in manifest => invalid', () => {
  const report = evaluatePolicy({
    baseManifest: buildManifest(HASHES),
    workingManifest: buildManifest(HASHES),
    currentHashes: HASHES,
    discovered: [...FILES, 'scripts/ci/sneaky.mjs'],
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.code === 'unlisted-protected-file'));
});

test('listed file missing on disk => invalid', () => {
  const partial = { ...HASHES };
  delete partial['.github/workflows/ci.yml'];
  const report = evaluatePolicy({
    baseManifest: buildManifest(HASHES),
    workingManifest: buildManifest(HASHES),
    currentHashes: partial,
    discovered: FILES,
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.code === 'file-missing'));
});

test('no manifest at base => bootstrap (first landing PR allowed)', () => {
  const report = evaluatePolicy({
    baseManifest: null,
    workingManifest: buildManifest(HASHES),
    currentHashes: HASHES,
    discovered: FILES,
  });
  assert.equal(report.ok, true);
  assert.equal(report.state, 'bootstrap');
});

test('consistent manifest change vs base => policy-update flagged, not blocked', () => {
  const next = { ...HASHES, 'scripts/ci/risk-engine.mjs': 'hash-v2' };
  const report = evaluatePolicy({
    baseManifest: buildManifest(HASHES),
    workingManifest: buildManifest(next),
    currentHashes: next,
    discovered: FILES,
  });
  assert.equal(report.ok, true);
  assert.equal(report.state, 'policy-update');
  assert.deepEqual(report.changed, ['scripts/ci/risk-engine.mjs']);
  assert.match(report.note, /Critical/);
});

test('manifest schema is enforced', () => {
  const report = evaluatePolicy({
    baseManifest: null,
    workingManifest: { schema: 'evil.v1', files: {} },
    currentHashes: {},
    discovered: [],
  });
  assert.equal(report.ok, false);
  assert.equal(report.errors[0].code, 'manifest-missing');
});

test('sha256 is stable and hex-encoded', () => {
  const a = sha256('hello');
  assert.equal(a, sha256('hello'));
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, sha256('hello!'));
  assert.equal(buildManifest({}).schema, POLICY_SCHEMA);
});
