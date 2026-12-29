#!/usr/bin/env node
/**
 * Durable task ledger — the resume point after agent/session restarts.
 *
 * Storage: local JSON at `.muse/task-ledger.json` (gitignored), written
 * atomically (tmp file + rename). No secrets are ever accepted: any record
 * containing a suspicious key name is rejected.
 *
 * The self-healing round limit lives here (SELF_HEAL_LIMIT) so the runbook in
 * docs/ci/self-healing.md and the scripts enforce the same bound.
 *
 * Usage:
 *   node scripts/ci/task-ledger.mjs init --task <id> [--openspec <change>] [--branch <b>] [--risk <level>]
 *   node scripts/ci/task-ledger.mjs record --task <id> --data '<json>'   # deep merge
 *   node scripts/ci/task-ledger.mjs heal --task <id>                     # count a round; blocked after the limit
 *   node scripts/ci/task-ledger.mjs show [--task <id>]
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
export const LEDGER_PATH =
  process.env.COLLECTIONS_LEDGER_PATH ??
  path.join(REPO_ROOT, ".muse", "task-ledger.json");
export const SELF_HEAL_LIMIT = 5;
const SCHEMA = "essex-collections.ledger.v1";

const FORBIDDEN_KEY =
  /(secret|token|password|passwd|api[-_]?key|access[-_]?key|private[-_]?key|credential)/i;

export function emptyLedger() {
  return { schema: SCHEMA, tasks: {} };
}

export function loadLedger(file = LEDGER_PATH) {
  if (!existsSync(file)) return emptyLedger();
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed?.schema !== SCHEMA || typeof parsed.tasks !== "object")
      return emptyLedger();
    return parsed;
  } catch {
    return emptyLedger();
  }
}

export function saveLedger(ledger, file = LEDGER_PATH) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(ledger, null, 2) + "\n", "utf8");
  renameSync(tmp, file); // atomic on the same filesystem
}

/** Reject records that look like they carry secrets. */
export function assertNoSecrets(value, trail = "data") {
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertNoSecrets(item, `${trail}[${i}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN_KEY.test(key)) {
        throw new Error(
          `refusing to store suspicious ledger field ${trail}.${key} (no secrets in the ledger)`,
        );
      }
      assertNoSecrets(child, `${trail}.${key}`);
    }
  }
}

function deepMerge(target, patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      target[key] &&
      typeof target[key] === "object" &&
      !Array.isArray(target[key])
    ) {
      deepMerge(target[key], value);
    } else {
      target[key] = value;
    }
  }
  return target;
}

export function initTask(taskId, fields = {}, file = LEDGER_PATH) {
  const ledger = loadLedger(file);
  if (!ledger.tasks[taskId]) {
    const now = new Date().toISOString();
    ledger.tasks[taskId] = {
      taskId,
      openspecChange: null,
      branch: null,
      riskLevel: null,
      testMatrix: null,
      localResults: {},
      prUrl: null,
      prNumber: null,
      ciAttempts: 0,
      failureReasons: [],
      selfHealRounds: 0,
      selfHealBlocked: false,
      commitSha: null,
      autoMergeStatus: "not-started",
      deploymentStatus: "not-started",
      productionVerification: "not-started",
      rollbackStatus: "none",
      blockers: [],
      events: [],
      createdAt: now,
      updatedAt: now,
    };
  }
  assertNoSecrets(fields);
  deepMerge(ledger.tasks[taskId], fields);
  ledger.tasks[taskId].updatedAt = new Date().toISOString();
  saveLedger(ledger, file);
  return ledger.tasks[taskId];
}

export function recordTask(taskId, patch, file = LEDGER_PATH) {
  const ledger = loadLedger(file);
  if (!ledger.tasks[taskId])
    throw new Error(`unknown task: ${taskId} (run init first)`);
  assertNoSecrets(patch);
  deepMerge(ledger.tasks[taskId], patch);
  ledger.tasks[taskId].updatedAt = new Date().toISOString();
  saveLedger(ledger, file);
  return ledger.tasks[taskId];
}

/** Count one self-healing round; report blocked once the limit is reached. */
export function recordHealRound(taskId, file = LEDGER_PATH) {
  const ledger = loadLedger(file);
  const task = ledger.tasks[taskId];
  if (!task) throw new Error(`unknown task: ${taskId} (run init first)`);
  if (task.selfHealRounds >= SELF_HEAL_LIMIT) {
    task.selfHealBlocked = true;
    task.updatedAt = new Date().toISOString();
    saveLedger(ledger, file);
    return {
      rounds: task.selfHealRounds,
      limit: SELF_HEAL_LIMIT,
      blocked: true,
      task,
    };
  }
  task.selfHealRounds += 1;
  task.ciAttempts = (task.ciAttempts ?? 0) + 1;
  task.events.push({
    at: new Date().toISOString(),
    what: `self-heal round ${task.selfHealRounds}/${SELF_HEAL_LIMIT}`,
  });
  task.updatedAt = new Date().toISOString();
  saveLedger(ledger, file);
  return {
    rounds: task.selfHealRounds,
    limit: SELF_HEAL_LIMIT,
    blocked: false,
    task,
  };
}

function parseArgs(argv) {
  const args = {
    cmd: null,
    task: null,
    data: null,
    openspec: null,
    branch: null,
    risk: null,
    json: false,
  };
  args.cmd = argv[0] ?? null;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--task") args.task = argv[++i];
    else if (a === "--data") args.data = argv[++i];
    else if (a === "--openspec") args.openspec = argv[++i];
    else if (a === "--branch") args.branch = argv[++i];
    else if (a === "--risk") args.risk = argv[++i];
    else if (a === "--json") args.json = true;
    else if (a === "--help" || a === "-h") args.cmd = "help";
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

const HELP = `task-ledger.mjs <init|record|heal|show> [--task id] [--data json] [--openspec c] [--branch b] [--risk level] [--json]`;

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`task-ledger: ${err.message}`);
    process.exit(1);
  }

  try {
    switch (args.cmd) {
      case "init": {
        if (!args.task) throw new Error("init requires --task");
        const fields = {};
        if (args.openspec) fields.openspecChange = args.openspec;
        if (args.branch) fields.branch = args.branch;
        if (args.risk) fields.riskLevel = args.risk;
        const task = initTask(args.task, fields);
        console.log(JSON.stringify(task, null, 2));
        break;
      }
      case "record": {
        if (!args.task || !args.data)
          throw new Error("record requires --task and --data");
        const patch = JSON.parse(args.data);
        const task = recordTask(args.task, patch);
        console.log(JSON.stringify(task, null, 2));
        break;
      }
      case "heal": {
        if (!args.task) throw new Error("heal requires --task");
        const result = recordHealRound(args.task);
        console.log(JSON.stringify(result, null, 2));
        if (result.blocked) {
          console.error(
            `task-ledger: self-healing limit reached (${result.limit} rounds) — stop and report a blocker`,
          );
          process.exit(2);
        }
        break;
      }
      case "show": {
        const ledger = loadLedger();
        const out = args.task ? (ledger.tasks[args.task] ?? null) : ledger;
        if (args.task && !out) {
          console.error(`task-ledger: unknown task: ${args.task}`);
          process.exit(1);
        }
        console.log(JSON.stringify(out, null, 2));
        break;
      }
      case "help":
        console.log(HELP);
        break;
      default:
        console.error(HELP);
        process.exit(1);
    }
  } catch (err) {
    console.error(`task-ledger: ${err.message}`);
    process.exit(1);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
