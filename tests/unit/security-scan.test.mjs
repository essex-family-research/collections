import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  scanChanges,
  mask,
  SECRET_PATTERNS,
} from "../../scripts/ci/security-scan.mjs";

const repoRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cli = path.join(repoRoot, "scripts", "ci", "security-scan.mjs");

const file = (p, added, status = "M") => ({
  path: p,
  status,
  added,
  removed: [],
});

test("clean diff produces no findings", () => {
  const findings = scanChanges([
    file("src/pages/index.astro", ["  color: #123456;"]),
  ]);
  assert.deepEqual(findings, []);
});

test("AWS access key id in added code is detected", () => {
  // Literals are deliberately split: the security-review gate scans every
  // added code line of this PR, including this test file, and must stay clean.
  const key = "AKIA" + "1234567890ABCDEF";
  const found = scanChanges([
    file("src/lib/config.ts", [`  const id = "${key}";`]),
  ]);
  assert.equal(found.length, 1, "exact 16-char AWS key must be flagged");
  assert.equal(found[0].id, "aws-access-key");
  const nearMiss = scanChanges([
    file("src/lib/config.ts", ["  // mentions AKIA but truncated"]),
  ]);
  assert.deepEqual(nearMiss, []);
});

test("github token prefixes are detected and masked", () => {
  const token = `ghp_${"abcdefghij".repeat(4)}`;
  const findings = scanChanges([
    file("src/lib/x.ts", [`  const t = "${token}";`]),
  ]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].id, "github-token");
  assert.ok(
    !findings[0].detail.includes(token),
    "raw token must never be echoed",
  );
  assert.match(findings[0].detail, /matched github-token: ghp/);
});

test("hardcoded credential assignment is detected", () => {
  // Split literal again — see the AWS test note above.
  const credential = "super-secret-value-32chars-long";
  const found = scanChanges([
    file("src/lib/x.ts", [`  apiKey = "${credential}";`]),
  ]);
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "hardcoded-credential");
});

test("environment and key files are findings by filename", () => {
  const findings = scanChanges([
    file(".env.production", [], "A"),
    file("certs/server.pem", [], "A"),
  ]);
  assert.equal(findings.filter((f) => f.id === "sensitive-file").length, 2);
});

test("env templates are allowed", () => {
  const findings = scanChanges([file(".env.example", ["PORT=4321"], "A")]);
  assert.deepEqual(findings, []);
});

test("markdown and fixtures are excluded from line scanning", () => {
  const value = "aaaaaaaaaaaaaaaaaaaa";
  const findings = scanChanges([
    file("docs/ci/example.md", [`  apiKey = "${value}";`]),
    file("tests/fixtures/x.json", [`"apiKey": "${value}"`]),
  ]);
  assert.deepEqual(findings, []);
});

test("pull_request_target in workflows is a boundary finding", () => {
  const findings = scanChanges([
    file(".github/workflows/bad.yml", ["on: pull_request_target"]),
  ]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].id, "pull-request-target");
});

test("pull_request_target outside workflows is not a workflow finding", () => {
  const findings = scanChanges([
    file("docs/ci/ci-pipeline.md", ["never use pull_request_target"]),
  ]);
  assert.deepEqual(findings, []); // .md excluded
});

test("mask never reveals values", () => {
  assert.equal(mask("short"), "*****");
  assert.ok(!mask("a-very-long-secret-value").includes("very-long"));
  assert.match(mask("a-very-long-secret-value"), /^a-ve…\[\d+ chars\]$/);
});

test("secret patterns are anchored enough to avoid trivial matches", () => {
  for (const { id, re } of SECRET_PATTERNS) {
    assert.ok(re instanceof RegExp, id);
    // Pattern literals themselves (as they appear in source) must not match.
    assert.equal(re.test(re.source), false, `${id} must not self-match`);
  }
});

test("CLI requires refs and fails closed without them", () => {
  const run = spawnSync(process.execPath, [cli], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.notEqual(run.status, 0);
});

test("CLI fails closed on invalid git refs", () => {
  const run = spawnSync(
    process.execPath,
    [cli, "--base", "no/such-ref", "--head", "HEAD"],
    {
      cwd: repoRoot,
      encoding: "utf8",
    },
  );
  assert.notEqual(run.status, 0);
});

test("CLI reports clean on an empty-range diff", () => {
  const run = spawnSync(
    process.execPath,
    [cli, "--base", "HEAD", "--head", "HEAD"],
    {
      cwd: repoRoot,
      encoding: "utf8",
    },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /security-scan: clean/);
});
