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
			// Fail-closed default: only the exact string "true" enables the
			// member-only catalogue APIs; production stays off until release.
			WILLS_CATALOGUE_ENABLED: bindings.text("false"),
		},
		observability: {
			enabled: true,
		},
	},
});
