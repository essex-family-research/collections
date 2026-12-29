// Temporary diagnostic: reports presence + format only, NEVER prints values.
// Usage: node scripts/check-r2-env.mjs [VAR_NAME ...]
const names = process.argv.slice(2);
const fallback = [
  "R2_ARCHIVES_SECRET_ACCESS_KEY",
  "R2_ARCHIVES_SECRET_ACCESS_KEY", // as literally requested (duplicate)
  "R2_ARCHIVES_ACCESS_KEY_ID",
  "R2_ARCHIVES_ACCOUNT_ID",
  "R2_ARCHIVES_ENDPOINT",
];
const targets = names.length ? names : fallback;

const describe = (v) => {
  if (v === undefined) return "NOT SET (undefined)";
  if (v === "") return "SET BUT EMPTY";
  const trimmed = v.trim();
  const issues = [];
  if (v !== trimmed) issues.push("leading/trailing whitespace");
  if (/["']/.test(v)) issues.push("contains quote chars");
  if (/\s/.test(v)) issues.push("contains internal whitespace");
  if (trimmed.length < 16) issues.push("suspiciously short");
  // Cloudflare R2 secret keys are base64-ish (~40+ chars, A-Za-z0-9+/=)
  const base64ish = /^[A-Za-z0-9+/=_-]+$/.test(trimmed);
  const status = issues.length ? "SUSPECT: " + issues.join("; ") : "looks well-formed";
  return `SET len=${trimmed.length} base64ish=${base64ish} ${status}`;
};

for (const n of targets) console.log(`${n}: ${describe(process.env[n])}`);
