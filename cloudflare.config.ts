import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from '@astrojs/cloudflare/entrypoints/server' with { type: 'cf-worker' };

export default defineConfig({
	worker: {
		name: "collections",
		compatibilityDate: "2026-12-17",
		compatibilityFlags: ['global_fetch_strictly_public'],
		entrypoint,
		env: {
			ASSETS: bindings.assets(),
			// Private Wills originals bucket (pilot: see docs/wills-identity-contract.md).
			ARCHIVES: bindings.r2({ name: "essex-archives" }),
			// Enabled by Michael 2026-12-30 (dashboard + code now agree);
			// rollback = set "false" and redeploy. Only the exact string
			// "true" enables the member-only catalogue APIs. Guests are still
			// blocked 401 before any DB lookup; member requests fail closed
			// 503 until the database URL secrets are placed and the target
			// Neon branch is migrated.
			WILLS_CATALOGUE_ENABLED: bindings.text("true"),
		},
		observability: {
			enabled: true,
		},
	},
});
