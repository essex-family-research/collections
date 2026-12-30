import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkDevDatabase,
  confirmDevBranchArg,
  devBindingRefusals,
  endpointHostOf,
} from "../../scripts/wills/dev-guard.mjs";

const URL_DEV = "postgresql://writer@ep-dev-123.eu-central-1.aws.neon.tech/neondb?sslmode=require";
const SENTINEL = {
  environment: "dev",
  branch_id: "dev-wills",
  endpoint_host: "ep-dev-123.eu-central-1.aws.neon.tech",
  writer_role: "wills_writer_login",
};
const GOOD = {
  url: URL_DEV,
  branch: "dev-wills",
  confirm: "dev-wills",
  sentinel: SENTINEL,
  currentRole: "wills_writer_login",
  isSuperuser: false,
};

test("confirm flag parsing and endpoint host extraction", () => {
  assert.equal(confirmDevBranchArg(["--apply-dev", "--confirm-dev-branch=dev-wills"]), "dev-wills");
  assert.equal(confirmDevBranchArg(["--apply-dev"]), null);
  assert.equal(confirmDevBranchArg(["--confirm-dev-branch="]), null);
  assert.equal(endpointHostOf(URL_DEV), "ep-dev-123.eu-central-1.aws.neon.tech");
  assert.equal(endpointHostOf("https://example.com/db"), null);
  assert.equal(endpointHostOf("not a url"), null);
});

test("fully bound dev target passes", () => {
  assert.deepEqual(devBindingRefusals(GOOD), []);
});

test("refuses without confirm, with mismatched confirm, production branch", () => {
  assert.match(devBindingRefusals({ ...GOOD, confirm: null }).join(" "), /--confirm-dev-branch/);
  assert.match(
    devBindingRefusals({ ...GOOD, confirm: "other" }).join(" "),
    /does not match WILLS_DEV_BRANCH_ID/,
  );
  for (const branch of ["main", "primary", "prod", "production", "Production"]) {
    const refusals = devBindingRefusals({
      ...GOOD,
      branch,
      confirm: branch,
      sentinel: { ...SENTINEL, branch_id: branch },
    });
    assert.match(refusals.join(" "), /production branch name/, branch);
  }
});

test("refuses without sentinel row (production/unmigrated database)", () => {
  const refusals = devBindingRefusals({ ...GOOD, sentinel: null });
  assert.match(refusals.join(" "), /no .* sentinel row/);
});

test("refuses production sentinel, branch/endpoint/role mismatch, superuser", () => {
  assert.match(
    devBindingRefusals({ ...GOOD, sentinel: { ...SENTINEL, environment: "production" } }).join(" "),
    /not 'dev'/,
  );
  assert.match(
    devBindingRefusals({ ...GOOD, sentinel: { ...SENTINEL, branch_id: "dev-other" } }).join(" "),
    /sentinel branch_id/,
  );
  // The accident this guard exists for: dev env strings, production endpoint.
  assert.match(
    devBindingRefusals({
      ...GOOD,
      url: "postgresql://writer@ep-prod-999.eu-central-1.aws.neon.tech/neondb",
    }).join(" "),
    /endpoint_host does not match/,
  );
  assert.match(
    devBindingRefusals({ ...GOOD, currentRole: "neondb_owner" }).join(" "),
    /writer_role does not match/,
  );
  assert.match(
    devBindingRefusals({ ...GOOD, isSuperuser: true }).join(" "),
    /superuser/,
  );
});

test("checkDevDatabase queries sentinel + role and refuses cleanly on error", async () => {
  const sql = {
    query: async (statement) =>
      statement.includes("wills_environment")
        ? [SENTINEL]
        : [{ role: "wills_writer_login", is_superuser: false }],
  };
  assert.deepEqual(
    await checkDevDatabase(sql, { url: URL_DEV, branch: "dev-wills", confirm: "dev-wills" }),
    [],
  );
  const broken = { query: async () => { throw new Error("relation does not exist"); } };
  const refusals = await checkDevDatabase(broken, {
    url: URL_DEV, branch: "dev-wills", confirm: "dev-wills",
  });
  assert.match(refusals.join(" "), /sentinel row/);
  assert.ok(!refusals.join(" ").includes("writer@"), "refusals never leak credentials");
});
