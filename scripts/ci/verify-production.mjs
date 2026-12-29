#!/usr/bin/env node
import process from "node:process";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_ATTEMPTS = 24;

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function requestJson(
  url,
  { fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {},
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    const text = await response.text();
    return { response, body: parseJson(text), text };
  } finally {
    clearTimeout(timer);
  }
}

export function validateHealth(
  result,
  { expectedCommit, expectedVersion } = {},
) {
  const errors = [];
  if (!result?.response || result.response.status !== 200)
    errors.push(
      `health HTTP status is ${result?.response?.status ?? "unavailable"}`,
    );
  const body = result?.body;
  if (!body || body.status !== "ok") errors.push("health status is not ok");
  if (body?.service !== "collections")
    errors.push("health service is not collections");
  if (!body?.version || typeof body.version !== "string")
    errors.push("health version is missing");
  if (expectedVersion && body?.version !== expectedVersion)
    errors.push(
      `version mismatch: expected ${expectedVersion}, got ${body?.version}`,
    );
  if (expectedCommit && body?.commit !== expectedCommit)
    errors.push(
      `commit mismatch: expected ${expectedCommit}, got ${body?.commit}`,
    );
  return { ok: errors.length === 0, errors, body };
}

export async function verifyProduction({
  url,
  expectedCommit,
  expectedVersion,
  attempts = DEFAULT_ATTEMPTS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  checkHome = true,
  intervalMs = 10_000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (!url)
    return {
      ok: false,
      errors: ["PRODUCTION_URL is not configured"],
      attempts: 0,
    };
  const base = url.replace(/\/$/, "");
  let last = { ok: false, errors: ["verification did not run"] };
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const health = await requestJson(`${base}/api/health`, {
        fetchImpl,
        timeoutMs,
      });
      last = validateHealth(health, { expectedCommit, expectedVersion });
      if (last.ok && checkHome) {
        const home = await fetchImpl(`${base}/`, {
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!home.ok)
          last = {
            ok: false,
            errors: [`homepage HTTP status is ${home.status}`],
            body: last.body,
          };
      }
      if (last.ok) return { ...last, attempts: attempt };
    } catch (error) {
      last = {
        ok: false,
        errors: [
          error?.name === "AbortError"
            ? "request timed out"
            : String(error?.message ?? error),
        ],
      };
    }
    if (attempt < attempts) await sleep(intervalMs);
  }
  return { ...last, attempts };
}

function help() {
  console.log(
    "Usage: node scripts/ci/verify-production.mjs --url https://example.test [--commit SHA] [--version VERSION]",
  );
}

if (process.argv[1]?.endsWith("verify-production.mjs")) {
  if (process.argv.includes("--help")) help();
  else {
    const get = (flag) => {
      const i = process.argv.indexOf(flag);
      return i >= 0 ? process.argv[i + 1] : undefined;
    };
    const url = get("--url") ?? process.env.PRODUCTION_URL;
    const result = await verifyProduction({
      url,
      expectedCommit: get("--commit") ?? process.env.EXPECTED_COMMIT_SHA,
      expectedVersion: get("--version") ?? process.env.EXPECTED_VERSION,
      attempts: Number(get("--attempts") ?? DEFAULT_ATTEMPTS),
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exit(1);
  }
}
