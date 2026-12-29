import type { APIRoute } from "astro";
import pkg from "../../../package.json";
import { resolveCommit } from "../../lib/commit.mjs";

export const prerender = false;

// Build-time identity only — no secrets. PUBLIC_COMMIT_SHA is injected by CI
// and Cloudflare Workers Builds (see docs/ci/cloudflare-deployment.md);
// resolveCommit fails closed: only a hex SHA (7-40 chars, normalized
// lowercase) is reported, and anything else ("main", "", unset, non-hex)
// reports `unknown` so verification never matches a branch name.
const VERSION: string = pkg.version;
const COMMIT: string = resolveCommit(import.meta.env.PUBLIC_COMMIT_SHA);

export const GET: APIRoute = () => {
  return new Response(
    JSON.stringify({
      status: "ok",
      service: "collections",
      version: VERSION,
      commit: COMMIT,
      timestamp: new Date().toISOString(),
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    },
  );
};
