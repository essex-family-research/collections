// Thin wrapper; logic + contract in src/lib/admin/service.ts (contract v1, d070aa4).
// PATCH sets one file's rightsStatus + rightsEvidence (see docs/admin-api.md).
import type { APIRoute } from "astro";
import { env as workerEnv } from "cloudflare:workers";
import { adminFilePatch } from "../../../../../../lib/admin/service";
import { runtimeEnv } from "../../../../../../lib/wills/server/http";

export const prerender = false;
const envOf = (locals: unknown) => ({ ...runtimeEnv(locals), ...(workerEnv as Record<string, unknown>) });
const run: APIRoute = async ({ request, params, locals }) =>
  adminFilePatch("WILL", String(params.id ?? ""), String(params.fileId ?? ""))(request, envOf(locals));
export const PATCH: APIRoute = run;
