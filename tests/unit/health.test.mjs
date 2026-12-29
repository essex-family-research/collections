import { test } from 'node:test';
import assert from 'node:assert/strict';

// Minimal first unit test to validate the Node built-in test runner wiring
// (`npm run test:unit` -> `node --test tests/unit`). Real coverage lands with
// the risk engine, aggregator, policy, ledger, and rollback suites.
test('node test runner is wired', () => {
  assert.equal(1 + 1, 2);
});
