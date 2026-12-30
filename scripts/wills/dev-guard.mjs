/**
 * Production guard for the Wills dev write scripts (import, import-pilot,
 * publish). The old guard trusted two environment strings — a URL and a
 * branch name that merely did not look like production — so pointing
 * WILLS_DEV_DATABASE_URL at Production with WILLS_DEV_BRANCH_ID=dev would
 * have written to Production. This guard binds four independent facts and
 * refuses before any write unless all of them agree:
 *
 *   1. `--confirm-dev-branch=<branch-id>` on the command line, exactly
 *      matching WILLS_DEV_BRANCH_ID (a deliberate, typed confirmation);
 *   2. the branch id is not a production-looking name;
 *   3. a sentinel row in the target database itself
 *      (collections.wills_environment, migration 003) says
 *      environment='dev' and names the same branch id, the same endpoint
 *      host as the connection URL, and the same login role as the
 *      connection's current_user;
 *   4. the login role is not a superuser.
 *
 * The sentinel row is seeded by the owner on the dev branch only; migration
 * 003 creates the table but deliberately inserts no row, so a production
 * database (no row, or environment='production') is refused by default.
 * This is an accident guard, not an authorization boundary: anyone who can
 * already write a dev sentinel into Production can defeat it, which is why
 * the writer credential itself must never be a production credential.
 */

export const PRODUCTION_BRANCH = /^(main|primary|prod|production)$/i;

/** Extract `--confirm-dev-branch=<value>`; null when absent or empty. */
export function confirmDevBranchArg(args) {
  const hit = args.find((a) => a.startsWith("--confirm-dev-branch="));
  if (!hit) return null;
  const value = hit.slice("--confirm-dev-branch=".length).trim();
  return value.length > 0 ? value : null;
}

/** Hostname of a postgres connection URL, or null when unparseable. */
export function endpointHostOf(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:")
      return null;
    return parsed.hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * Pure binding check. `sentinel` is the collections.wills_environment row
 * (or null), `currentRole` the connection's current_user, `isSuperuser`
 * its pg_roles.rolsuper. Returns a list of refusal reasons (empty = pass).
 * Reasons never include the connection URL or any credential material.
 */
export function devBindingRefusals({
  url,
  branch,
  confirm,
  sentinel,
  currentRole,
  isSuperuser,
}) {
  const refusals = [];
  if (!url) refusals.push("WILLS_DEV_DATABASE_URL is not set");
  if (!branch) refusals.push("WILLS_DEV_BRANCH_ID is not set");
  if (branch && PRODUCTION_BRANCH.test(branch))
    refusals.push("WILLS_DEV_BRANCH_ID is a production branch name");
  if (!confirm)
    refusals.push("--confirm-dev-branch=<branch-id> is required");
  else if (branch && confirm !== branch)
    refusals.push("--confirm-dev-branch does not match WILLS_DEV_BRANCH_ID");
  const host = url ? endpointHostOf(url) : null;
  if (url && !host)
    refusals.push("WILLS_DEV_DATABASE_URL is not a postgres URL with a host");
  if (!sentinel) {
    refusals.push(
      "no collections.wills_environment sentinel row in the target database (refusing: not a seeded dev branch)",
    );
  } else {
    if (sentinel.environment !== "dev")
      refusals.push("sentinel environment is not 'dev'");
    if (branch && sentinel.branch_id !== branch)
      refusals.push("sentinel branch_id does not match WILLS_DEV_BRANCH_ID");
    if (host && String(sentinel.endpoint_host).toLowerCase() !== host)
      refusals.push(
        "sentinel endpoint_host does not match the connection URL host",
      );
    if (!currentRole || sentinel.writer_role !== currentRole)
      refusals.push("sentinel writer_role does not match the login role");
  }
  if (isSuperuser) refusals.push("login role is a superuser");
  return refusals;
}

/**
 * Query the sentinel + login role through `sql` (a neon client) and return
 * the refusal list. A missing sentinel table/row is a refusal, not a crash:
 * an unmigrated or production database must be refused cleanly.
 */
export async function checkDevDatabase(sql, { url, branch, confirm }) {
  let sentinel = null;
  let currentRole = null;
  let isSuperuser = false;
  try {
    const rows = await sql.query(
      `SELECT environment, branch_id, endpoint_host, writer_role
       FROM collections.wills_environment WHERE singleton = true`,
    );
    sentinel = rows[0] ?? null;
  } catch {
    sentinel = null;
  }
  try {
    const rows = await sql.query(
      `SELECT current_user AS role,
              coalesce((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false) AS is_superuser`,
    );
    currentRole = rows[0]?.role ?? null;
    isSuperuser = rows[0]?.is_superuser === true;
  } catch {
    currentRole = null;
  }
  return devBindingRefusals({
    url,
    branch,
    confirm,
    sentinel,
    currentRole,
    isSuperuser,
  });
}

/**
 * Assert the dev binding or exit(2) with the refusal reasons. Call after
 * local validation, before the first write (the sentinel read is the only
 * query that runs before this returns).
 */
export async function assertDevDatabase(sql, binding) {
  const refusals = await checkDevDatabase(sql, binding);
  if (refusals.length > 0) {
    console.error(
      `Refusing to write: dev-branch guard failed:\n- ${refusals.join("\n- ")}`,
    );
    process.exit(2);
  }
}
