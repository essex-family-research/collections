// @ts-check
import { defineConfig } from 'astro/config';

import cloudflare from '@astrojs/cloudflare';

// https://astro.build/config
//
// Same-domain namespace (openspec/changes/same-domain-collections-namespace):
// `site` is the canonical www origin (canonical/og URLs), and `build.assets`
// moves every emitted Astro asset under /collections/_astro/* so www routing
// never collides with static-page's /_astro/* namespace. See
// docs/same-domain-routing.md.
export default defineConfig({
  site: 'https://www.essexfamilyresearch.org',
  adapter: cloudflare(),
  build: {
    assets: 'collections/_astro',
  },
});
