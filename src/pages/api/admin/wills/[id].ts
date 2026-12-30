// Thin wrapper; logic + contract in src/lib/admin/service.ts (contract v1, d070aa4).
import type { APIRoute } from "astro";
import { env as workerEnv } from "cloudflare:workers";
import { adminGet, adminPatch, adminTransition } from "../../../../lib/admin/service";
import { runtimeEnv } from "../../../../lib/wills/server/http";

export const prerender = false;
const envOf = (locals: unknown) => ({ ...runtimeEnv(locals), ...(workerEnv as Record<string, unknown>) });
const run: APIRoute = async ({ request, params, locals }) => {
  const id = String(params.id ?? "");
  const h = request.method === "PATCH" ? adminPatch("WILL", id)
    : request.method === "DELETE" ? adminTransition("WILL", id, "delete")
    : adminGet("WILL", id);
  return h(request, envOf(locals));
};
export const GET: APIRoute = run;
export const PATCH: APIRoute = run;
export const DELETE: APIRoute = run;
