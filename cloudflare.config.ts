import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from '@astrojs/cloudflare/entrypoints/server' with { type: 'cf-worker' };

export default defineConfig({
	worker: {
		name: "collections",
		compatibilityDate: "2026-12-17",
		compatibilityFlags: ['global_fetch_strictly_public'],
		entrypoint,
		// Same-domain www routes are dashboard-managed and intentionally NOT
		// listed here as active keys: adding them would apply on the next
		// Workers Builds deploy (the owner's production gate). The exact six
		// routes to apply later, plus preservation/rollback checklists, live
		// in docs/same-domain-routing.md:
		//   www.essexfamilyresearch.org/maps
		//   www.essexfamilyresearch.org/maps/*
		//   www.essexfamilyresearch.org/wills
		//   www.essexfamilyresearch.org/wills/*
		//   www.essexfamilyresearch.org/collections
		//   www.essexfamilyresearch.org/collections/*
		env: {
			ASSETS: bindings.assets(),
			// Matches the existing production SESSION KV namespace (Astro adapter
			// session storage) so cf deploy does not drop the binding.
			SESSION: bindings.kv({ id: "b4baa3570f6744e08c7797c8f8c70f4b" }),
			// Private Wills originals bucket (pilot: see docs/wills-identity-contract.md).
			ARCHIVES: bindings.r2({ name: "essex-archives" }),
			// Enabled by Michael 2026-12-30 (dashboard + code now agree);
			// rollback = set "false" and redeploy. Only the exact string
			// "true" enables the member-only catalogue APIs. Guests are still
			// blocked 401 before any DB lookup; member requests fail closed
			// 503 until the database URL secrets are placed and the target
			// Neon branch is migrated.
			WILLS_CATALOGUE_ENABLED: bindings.text("true"),
			// Current studio Worker (same target platform binds:
			// editorial-studio-preview). POST /api/admin/authorize still
			// requires the x-internal-secret header on this binding; retarget
			// the binding AND rotate STUDIO_SERVICE_CREDENTIAL together at
			// studio production cutover.
			STUDIO: bindings.worker({ worker: "editorial-studio-preview" }),
		},
		observability: {
			enabled: true,
		},
	},
});
