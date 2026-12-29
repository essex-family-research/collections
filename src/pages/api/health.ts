import type { APIRoute } from "astro";
import pkg from "../../../package.json";

export const prerender = false;

// Build-time identity only — no secrets. PUBLIC_COMMIT_SHA is injected by CI
// and Cloudflare Workers Builds (see docs/ci/cloudflare-deployment.md);
// without it we report `unknown` rather than guessing.
const VERSION: string = pkg.version;
const COMMIT: string = import.meta.env.PUBLIC_COMMIT_SHA ?? "unknown";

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
