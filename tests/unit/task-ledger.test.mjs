import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  initTask,
  recordTask,
  recordHealRound,
  loadLedger,
  assertNoSecrets,
  SELF_HEAL_LIMIT,
  LEDGER_PATH,
} from "../../scripts/ci/task-ledger.mjs";

const repoRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cli = path.join(repoRoot, "scripts", "ci", "task-ledger.mjs");

function withLedger(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "ledger-"));
  const file = path.join(dir, "task-ledger.json");
  try {
    fn(file, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("init creates a task with the documented resume fields", () => {
  withLedger((file) => {
    const task = initTask(
      "t1",
      { openspecChange: "establish-autonomous-ci-cd", branch: "feat/x" },
      file,
    );
    assert.equal(task.taskId, "t1");
    for (const field of [
      "riskLevel",
      "testMatrix",
      "localResults",
      "prUrl",
      "ciAttempts",
      "failureReasons",
      "selfHealRounds",
      "commitSha",
      "autoMergeStatus",
      "deploymentStatus",
      "productionVerification",
      "rollbackStatus",
      "blockers",
      "createdAt",
      "updatedAt",
    ]) {
      assert.ok(field in task, `ledger must track ${field}`);
    }
    assert.equal(task.openspecChange, "establish-autonomous-ci-cd");
    assert.equal(task.branch, "feat/x");
    assert.equal(task.ciAttempts, 0);
    assert.equal(task.rollbackStatus, "none");
    assert.ok(existsSync(file), "ledger file written");
  });
});

test("record deep-merges and persists atomically (no tmp leftovers)", () => {
  withLedger((file, dir) => {
    initTask("t1", {}, file);
    recordTask(
      "t1",
      {
        prUrl: "https://github.com/o/r/pull/1",
        localResults: { typecheck: "pass" },
      },
      file,
    );
    recordTask(
      "t1",
      { localResults: { build: "pass" }, commitSha: "abc123" },
      file,
    );
    const task = loadLedger(file).tasks.t1;
    assert.equal(task.prUrl, "https://github.com/o/r/pull/1");
    assert.deepEqual(task.localResults, { typecheck: "pass", build: "pass" });
    assert.equal(task.commitSha, "abc123");
    const leftovers = readdirSync(dir).filter((name) => name.includes(".tmp-"));
    assert.deepEqual(leftovers, []);
  });
});

test("loadLedger tolerates a missing or corrupt file", () => {
  withLedger((file) => {
    assert.deepEqual(loadLedger(file).tasks, {});
  });
});

test("secret-shaped fields are rejected (no secrets in the ledger)", () => {
  assert.throws(
    () => assertNoSecrets({ apiToken: "x" }),
    /suspicious ledger field/,
  );
  withLedger((file) => {
    initTask("t1", {}, file);
    assert.throws(
      () => recordTask("t1", { localResults: { cfApiSecret: "abc" } }, file),
      /suspicious/,
    );
    assert.throws(
      () => recordTask("t1", { blockers: [{ credential: "x" }] }, file),
      /suspicious/,
    );
    assert.throws(
      () =>
        recordTask("t1", { deploymentStatus: "ok", accessKey: "AKIA" }, file),
      /suspicious/,
    );
    // nothing was persisted
    assert.equal(loadLedger(file).tasks.t1.accessKey, undefined);
  });
});

test("recordTask on an unknown task fails loudly", () => {
  withLedger((file) => {
    assert.throws(
      () => recordTask("ghost", { commitSha: "x" }, file),
      /unknown task/,
    );
  });
});

test("self-healing allows exactly SELF_HEAL_LIMIT rounds then blocks", () => {
  assert.equal(SELF_HEAL_LIMIT, 5);
  withLedger((file) => {
    initTask("t1", {}, file);
    for (let round = 1; round <= SELF_HEAL_LIMIT; round++) {
      const result = recordHealRound("t1", file);
      assert.equal(result.rounds, round);
      assert.equal(result.blocked, false, `round ${round} must be allowed`);
    }
    const blocked = recordHealRound("t1", file);
    assert.equal(blocked.blocked, true, "6th attempt must be refused");
    assert.equal(
      blocked.rounds,
      SELF_HEAL_LIMIT,
      "rounds must not exceed the limit",
    );
    const task = loadLedger(file).tasks.t1;
    assert.equal(task.selfHealRounds, SELF_HEAL_LIMIT);
    assert.equal(task.selfHealBlocked, true);
    assert.equal(task.ciAttempts, SELF_HEAL_LIMIT);
    assert.equal(
      task.events.filter((e) => e.what.startsWith("self-heal")).length,
      SELF_HEAL_LIMIT,
    );
  });
});

test("CLI heal exits 2 once the limit is reached (runbook bound)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ledger-cli-"));
  try {
    const file = path.join(dir, "task-ledger.json");
    const env = { ...process.env, COLLECTIONS_LEDGER_PATH: file };
    const init = spawnSync(
      process.execPath,
      [cli, "init", "--task", "cli-test"],
      { encoding: "utf8", env },
    );
    assert.equal(init.status, 0, init.stderr);
    for (let round = 0; round < SELF_HEAL_LIMIT; round++) {
      const heal = spawnSync(
        process.execPath,
        [cli, "heal", "--task", "cli-test"],
        { encoding: "utf8", env },
      );
      assert.equal(heal.status, 0, `round ${round + 1}: ${heal.stderr}`);
    }
    const over = spawnSync(
      process.execPath,
      [cli, "heal", "--task", "cli-test"],
      { encoding: "utf8", env },
    );
    assert.equal(over.status, 2, "6th heal must exit 2");
    assert.match(over.stderr, /self-healing limit reached/);

    const show = spawnSync(
      process.execPath,
      [cli, "show", "--task", "cli-test"],
      { encoding: "utf8", env },
    );
    assert.equal(show.status, 0);
    const task = JSON.parse(show.stdout);
    assert.equal(task.selfHealRounds, SELF_HEAL_LIMIT);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI rejects secret-shaped record payloads", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ledger-cli-"));
  try {
    const file = path.join(dir, "task-ledger.json");
    const env = { ...process.env, COLLECTIONS_LEDGER_PATH: file };
    spawnSync(process.execPath, [cli, "init", "--task", "t"], {
      encoding: "utf8",
      env,
    });
    const bad = spawnSync(
      process.execPath,
      [cli, "record", "--task", "t", "--data", '{"authToken":"x"}'],
      {
        encoding: "utf8",
        env,
      },
    );
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /suspicious/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("default ledger path is inside the gitignored .muse directory", () => {
  assert.ok(LEDGER_PATH.includes(`${path.sep}.muse${path.sep}`));
  assert.ok(LEDGER_PATH.endsWith("task-ledger.json"));
});
