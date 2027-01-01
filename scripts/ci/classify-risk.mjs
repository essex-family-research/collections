#!/usr/bin/env node
/**
 * Risk classification CLI (git diff I/O + fail-closed behavior).
 *
 * Usage:
 *   node scripts/ci/classify-risk.mjs --base origin/main --head HEAD \
 *     [--out risk.json] [--github-output] [--ai-level low|medium|high|critical] \
 *     [--all-gates] [--fixture tests/fixtures/diff/x.json]
 *
 * Exit codes: 0 = classification produced; 1 = classifier error (fail closed,
 * the tests-passed aggregator blocks merge on missing/invalid output).
 *
 * Flags:
 *   --base/--head    refs to diff (three-dot = merge-base semantics, so only
 *                    the PR's own changes are classified).
 *   --fixture        read a JSON fixture instead of running git (tests).
 *   --out            also write the JSON result to a file.
 *   --github-output  append risk_level/gate_* outputs to $GITHUB_OUTPUT.
 *   --ai-level       AI assessment; the engine clamps it with max() so it can
 *                    only raise, never lower, the deterministic level.
 *   --all-gates      force every gate on (nightly Full CI Suite mode).
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyChange, GATE_KEYS } from "./risk-engine.mjs";

function parseArgs(argv) {
  const args = {
    base: null,
    head: null,
    out: null,
    githubOutput: false,
    aiLevel: null,
    allGates: false,
    fixture: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--base":
        args.base = argv[++i];
        break;
      case "--head":
        args.head = argv[++i];
        break;
      case "--out":
        args.out = argv[++i];
        break;
      case "--ai-level":
        args.aiLevel = argv[++i];
        break;
      case "--fixture":
        args.fixture = argv[++i];
        break;
      case "--github-output":
        args.githubOutput = true;
        break;
      case "--all-gates":
        args.allGates = true;
        break;
      case "-h":
      case "--help":
        args.help = true;
        break;
      default:
        throw new Error(`unknown argument: ${a}`);
    }
  }
  return args;
}

const HELP = `classify-risk.mjs — deterministic risk classification for a git diff

  --base <ref>          base ref (e.g. origin/main)
  --head <ref>          head ref (e.g. HEAD)
  --fixture <file.json> classify a fixture instead of a real git diff
  --out <file>          write the JSON result to a file
  --github-output       append outputs for GitHub Actions ($GITHUB_OUTPUT)
  --ai-level <level>    AI assessment (escalation only; clamped with max())
  --all-gates           force the Full CI Suite (nightly mode)
`;

/**
 * Parse `git diff --unified=0 --find-renames` output into changed files with
 * per-file added/removed lines. One git call for the whole diff.
 */
export function parseUnifiedDiff(diffText) {
  const files = [];
  if (typeof diffText !== "string" || diffText.length === 0) return files;

  const chunks = diffText.split(/^diff --git /m).slice(1);
  for (const raw of chunks) {
    const block = `diff --git ${raw}`;
    const lines = block.split("\n");

    let status = "M";
    if (/^new file mode /m.test(block)) status = "A";
    else if (/^deleted file mode /m.test(block)) status = "D";
    else if (/^rename from /m.test(block)) status = "R";
    else if (/^copy from /m.test(block)) status = "C";

    // Path: prefer `+++ b/<path>`, fall back to `--- a/<path>` for deletions,
    // then the `diff --git a/x b/y` header (binary diffs have no ---/+++ lines
    // and must not be dropped — fail-closed classification requires them).
    //
    // `---`/`+++` are file headers ONLY before the first `@@` hunk. After the
    // hunk opens, every line is content carrying a +/- prefix: an added line
    // whose content is `++ b/docs/notes.md` renders as `+++ b/docs/notes.md`
    // and a removed line whose content is `-- a/docs/notes.md` renders as
    // `--- a/docs/notes.md`. Scanning those would let diff content overwrite
    // the real path (path spoofing: an auth-file edit re-labelled as a docs
    // edit would drop the classification below High). Headers after the first
    // `@@` are therefore ignored entirely; the `diff --git` header below is
    // the always-present fallback.
    const firstHunk = lines.findIndex((line) => line.startsWith("@@"));
    const headerLines = firstHunk === -1 ? lines : lines.slice(0, firstHunk);
    let filePath = null;
    let oldPath = null;
    for (const line of headerLines) {
      if (line.startsWith("+++ ")) {
        const p = line.slice(4).trim();
        if (p !== "/dev/null") filePath = stripQuotes(p.replace(/^b\//, ""));
      } else if (line.startsWith("--- ")) {
        const p = line.slice(4).trim();
        if (p !== "/dev/null") oldPath = stripQuotes(p.replace(/^a\//, ""));
      }
    }
    // Renames/copies also carry `rename from/to` / `copy from/to` headers; a
    // pure (content-identical) rename has no ---/+++ lines at all, so fall
    // back to them to recover both paths. The old path MUST be classified
    // too — renaming a Critical file away is still a Critical change.
    if (oldPath === null) {
      const from = /^rename from (.+)$/m.exec(block) ?? /^copy from (.+)$/m.exec(block);
      if (from) oldPath = stripQuotes(from[1].trim());
    }
    if (filePath === null && (status === "R" || status === "C")) {
      const to = /^rename to (.+)$/m.exec(block) ?? /^copy to (.+)$/m.exec(block);
      if (to) filePath = stripQuotes(to[1].trim());
      else {
        const m = /^diff --git a\/(.+) b\/(.+)$/.exec(lines[0] ?? "");
        if (m) filePath = stripQuotes(m[2]);
      }
    }
    filePath = filePath ?? oldPath;
    if (!filePath) {
      const m = /^diff --git a\/(.+) b\/(.+)$/.exec(lines[0] ?? "");
      if (m) filePath = stripQuotes(status === "D" ? m[1] : m[2]);
    }
    if (!filePath) continue;

    // Collect +/- lines only after the first hunk header (so `--- a/x`
    // file headers are never mistaken for removed lines).
    const added = [];
    const removed = [];
    let inHunk = false;
    for (const line of lines) {
      if (line.startsWith("@@")) {
        inHunk = true;
        continue;
      }
      if (!inHunk) continue;
      if (line.startsWith("\\")) continue; // "\ No newline at end of file"
      if (line.startsWith("+")) added.push(line.slice(1));
      else if (line.startsWith("-")) removed.push(line.slice(1));
      // context lines cannot occur with --unified=0, but skip them anyway
    }

    files.push({ path: filePath, status, added, removed });
    // A rename/copy changes BOTH paths: routing the old path through
    // classification prevents the rename-away bypass (e.g. moving
    // `.github/workflows/ci.yml` or `cloudflare.config.ts` to a docs path
    // must still classify Critical + independentQa).
    if ((status === "R" || status === "C") && oldPath && oldPath !== filePath) {
      files.push({ path: oldPath, status, added: [], removed: [] });
    }
  }
  return files;
}

function stripQuotes(p) {
  if (p.startsWith('"') && p.endsWith('"')) return p.slice(1, -1);
  return p;
}

function gitDiff(base, head) {
  return execFileSync(
    "git",
    [
      "diff",
      "--find-renames",
      "--unified=0",
      "--no-color",
      `${base}...${head}`,
    ],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
}

function writeGithubOutputs(result) {
  const outFile = process.env.GITHUB_OUTPUT;
  if (!outFile)
    throw new Error("--github-output requested but $GITHUB_OUTPUT is not set");
  // e2e_grep is interpolated into a shell command by the CI workflow, so only
  // whitelisted values are ever emitted (injection guard).
  const ALLOWED_GREP = new Set(["", "@home", "@health", "@smoke"]);
  const grep = result.scopes.e2eGrep ?? "";
  const safeGrep = ALLOWED_GREP.has(grep) ? grep : "";
  const matrix = JSON.stringify({
    schema: result.schema,
    riskLevel: result.riskLevel,
    deterministicLevel: result.deterministicLevel,
    gates: result.gates,
    scopes: result.scopes,
    aiLevel: result.aiLevel,
    diffFiles: result.diffFiles,
    fullCiSuite: result.fullCiSuite,
    allGatesForced: result.allGatesForced,
  });
  const lines = [
    `risk_level=${result.riskLevel}`,
    `deterministic_level=${result.deterministicLevel}`,
    `e2e_scope=${result.scopes.e2e}`,
    `unit_scope=${result.scopes.unit}`,
    `e2e_grep=${safeGrep}`,
    `ui_touched=${result.flags.uiTouched}`,
    `openspec_touched=${result.flags.openspecTouched}`,
    `matrix=${matrix}`,
  ];
  for (const key of GATE_KEYS) {
    lines.push(`gate_${key}=${result.gates[key] ? "true" : "false"}`);
  }
  appendFileSync(outFile, lines.join("\n") + "\n", "utf8");
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`classify-risk: ${err.message}`);
    console.error(HELP);
    process.exit(1);
  }
  if (args.help) {
    console.log(HELP);
    process.exit(0);
  }

  try {
    let files;
    let base = args.base;
    let head = args.head;

    if (args.fixture) {
      const fixturePath = path.resolve(args.fixture);
      const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
      files = fixture.files;
      base = base ?? fixture.base ?? "fixture-base";
      head = head ?? fixture.head ?? "fixture-head";
      if (!Array.isArray(files))
        throw new Error('fixture must contain a "files" array');
    } else {
      if (!args.base || !args.head) {
        throw new Error("--base and --head are required (or use --fixture)");
      }
      const diffText = gitDiff(args.base, args.head);
      files = parseUnifiedDiff(diffText);
    }

    const result = classifyChange({ files, aiLevel: args.aiLevel, base, head });

    if (args.allGates) {
      for (const key of GATE_KEYS) result.gates[key] = true;
      result.allGatesForced = true;
      result.scopes = { e2e: "full", unit: "full", e2eGrep: null };
      result.fullCiSuite = true;
      result.reasons.push({
        rule: "full-ci-forced",
        level: result.riskLevel,
        why: "--all-gates: Full CI Suite forced (scheduled/nightly run)",
      });
    }

    const json = JSON.stringify(result, null, 2);
    if (args.out) writeFileSync(args.out, json + "\n", "utf8");
    console.log(json);
    if (args.githubOutput) writeGithubOutputs(result);
    process.exit(0);
  } catch (err) {
    // Fail closed: any classifier error must block merge (spec:
    // "Classifier crash blocks merge").
    console.error(`classify-risk: error: ${err.message}`);
    if (err.stderr) console.error(String(err.stderr).slice(0, 4000));
    process.exit(1);
  }
}

// Run only when executed directly (unit tests import the parsers instead).
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
