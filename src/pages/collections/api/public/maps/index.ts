// Browser same-domain namespace wrapper (same-domain-collections-namespace):
// reuses the exact legacy handler so behavior cannot diverge. Legacy
// /api/public/maps stays for service bindings/platform callers.
import type { APIRoute } from "astro";
import { GET as handler } from "../../../../api/public/maps/index";

export const prerender = false;
export const GET: APIRoute = handler;
