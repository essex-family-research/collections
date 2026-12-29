/**
 * Build-time commit identity resolution for `/api/health`.
 *
 * Fails closed: only a hex SHA (7–40 characters) is reported, normalized to
 * lowercase. Any other value — a branch name like `"main"`, `""`,
 * `undefined`, `null`, non-hex text, surrounding whitespace only, or an
 * over-long hex string — resolves to `"unknown"` so deployment verification
 * never compares against a branch name or garbage.
 *
 * Pure and side-effect free: importable from Astro/TypeScript modules (via
 * JSDoc types) and directly from `node --test` unit tests.
 *
 * @param {unknown} raw - raw build-time value (e.g. `import.meta.env.PUBLIC_COMMIT_SHA`)
 * @returns {string} lowercase 7–40 character hex SHA, or `"unknown"`
 */
export function resolveCommit(raw) {
  if (typeof raw !== "string") {
    return "unknown";
  }
  // Tolerate stray surrounding whitespace (e.g. shell injection), then
  // require the entire remaining value to be a hex SHA of plausible length.
  const normalized = raw.trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(normalized)) {
    return "unknown";
  }
  return normalized;
}
