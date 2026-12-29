import type { APIRoute } from "astro";
import { env as workerEnv } from "cloudflare:workers";
import { handleDocument } from "../../../../lib/wills/server/document";
import { runtimeEnv } from "../../../../lib/wills/server/http";

/**
 * Member-gated document endpoint (collections-owned pilot; companion contract
 * `docs/wills-identity-contract.md`). All behavior — flag, identity, rate
 * limit, lookup ordering, Range/HEAD/304/416 handling, and the audit log —
 * lives in `src/lib/wills/server/document.ts`; this wrapper only adapts the
 * Astro locals/env.
 */
export const prerender = false;

const handler: APIRoute = async ({ request, params, locals }) => {
  const id = typeof params.id === "string" ? params.id : undefined;
  return handleDocument(request, { ...runtimeEnv(locals), ...(workerEnv as Record<string,unknown>) }, { id });
};

export const GET: APIRoute = handler;
export const HEAD: APIRoute = handler;
