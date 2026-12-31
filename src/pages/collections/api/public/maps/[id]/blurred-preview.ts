// Browser same-domain namespace wrapper (same-domain-collections-namespace):
// reuses the exact legacy handler so behavior cannot diverge.
import type { APIRoute } from "astro";
import { GET as handler } from "../../../../../api/public/maps/[id]/blurred-preview";

export const prerender = false;
export const GET: APIRoute = handler;
