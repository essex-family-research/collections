# Same-domain routing for collections (www.essexfamilyresearch.org)

Status: **routes documented, NOT applied.** This repository intentionally
contains no active route configuration; applying routes is an owner
(dashboard) gate. See `openspec/changes/same-domain-collections-namespace/`.

## Root cause (verified 2026-12-30)

With only `/maps/*` routed to the collections Worker, `www` traffic collided
with the static-page project's Astro namespace:

- `www.essexfamilyresearch.org/maps/` served collections HTML that
  referenced `/_astro/maps.*` CSS/JS — 404 on `www` (static-page owns
  `/_astro/*`; those assets are 200 only on
  `collections.wudessex.workers.dev`).
- `www /api/public/maps` 404 (static-page owns `/api/*`).
- `www /maps`, `/wills`, `/wills/` 404 (only `/maps/*` was routed).

Fix: a collision-free namespace. Everything browser-visible now lives under
`/maps/*`, `/wills/*`, or `/collections/*` (assets at
`/collections/_astro/*`, favicons at `/collections/favicon.*`, browser APIs
at `/collections/api/*`), so routing those three prefixes to the collections
Worker can never touch static-page's `/_astro/*` or `/api/*`.

## Cloudflare Routes to apply LATER (owner: Michael) — not active here

Apply in the Cloudflare dashboard, all six targeting Worker **`collections`**:

```
www.essexfamilyresearch.org/maps
www.essexfamilyresearch.org/maps/*
www.essexfamilyresearch.org/wills
www.essexfamilyresearch.org/wills/*
www.essexfamilyresearch.org/collections
www.essexfamilyresearch.org/collections/*
```

Each entry matches exactly the string above; the `*` entries are Cloudflare
`/*` suffix routes, not shell globs.

### Why not `/maps*`

A pattern such as `/maps*` (a wildcard glued to the segment) also matches
unrelated paths like `/mapsXYZ`, which static-page still owns. Use only the
exact path and its `/*` child pattern as listed.

### Deliberately not in `cloudflare.config.ts`

These routes are dashboard-managed. Listing them as active config keys would
apply them on the next Workers Builds deploy of this repository — which is
the production deploy gate owned by Michael. `cloudflare.config.ts` carries
only a pointer comment to this document.

## Sequence (strict order)

1. Merge this change and let Workers Builds deploy `collections`.
2. Verify **workers.dev** still works: `/maps/`, `/wills/`, one
   `/collections/_astro/*` asset, one `/collections/api/*` endpoint, and
   legacy `/api/health`.
3. Only then Michael applies the six dashboard routes.
4. Smoke **www**: `/maps/`, `/wills/`, one `/collections/_astro/*` asset,
   one `/collections/api/*` endpoint, plus `www /maps` → 308 → `/maps/` and
   `www /wills` → 308 → `/wills/` (query preserved).

## Deploy-preservation checklist (after EVERY deploy)

Cloudflare custom-domain routes are dashboard state that deploys must not
erase — verify after each Workers Builds deploy:

- [ ] All six route entries above still exist and target Worker
      `collections`.
- [ ] `www /maps/` and `www /wills/` render (styled, no missing assets).
- [ ] One `www /collections/_astro/*` asset returns 200.
- [ ] One `www /collections/api/*` endpoint responds (guest 401/503 is a
      healthy answer; 404 is not).
- [ ] `collections.wudessex.workers.dev` keeps serving `/maps/`, `/wills/`
      and `/collections/*` throughout (it never depends on the routes).

## Rollback (routes first, then code)

1. Remove the six routes in the dashboard first — `www` immediately falls
   back to static-page; workers.dev is unaffected either way.
2. Then revert the PR / redeploy collections.
3. No data migration is involved in either direction; application rollback is
   separate from database/content recovery (`scripts/ci/rollback.mjs` guards
   still apply for Worker-version rollback).

## Platform companion requirements (cross-repo, UNVERIFIED)

- **Identity headers**: the platform must forward the signed member
  identity headers on `/collections/api/wills/*` and
  `/collections/api/maps/*`, and on the `/maps/` and `/wills/` page
  requests. Today the platform contract says it forwards on
  `/api/wills/*` only (`docs/wills-identity-contract.md`). Until this
  lands, member features on `www` fail closed (401) by design; workers.dev
  legacy paths keep working.
- **Sign-in round trip**: `returnTo` still carries `/maps?...` and
  `/wills?...` (auth ticket contract unchanged). The canonical 308
  (`/maps` → `/maps/`, `/wills` → `/wills/`) preserves the query string, so
  the return lands on the exact record.
- **static-page**: must not claim `/collections/*` (it owns `/_astro/*`
  and `/api/*` only).

## CORS / CSP / cookies review

- **CORS**: none. Traffic is same-origin after cutover; no
  `Access-Control-Allow-Origin` is ever emitted (never `*`).
- **CSP**: one strict same-origin policy
  (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:;
  font-src 'self' data:; object-src 'none'; base-uri 'self';
  frame-ancestors 'none'; form-action 'self'`) applied by
  `src/middleware.ts` to SSR/API responses that do not set their own, and by
  `public/_headers` to static `/collections/*`, `/maps/*`, `/wills/*`.
  No `unsafe-eval`, no wildcards. The Scalar docs page keeps its own CSP.
- **Cookies**: collections sets no cookies today — none added, none
  widened (session state lives in the platform's `SESSION` KV, not browser
  cookies).

## Admin / docs / health reachability

- Via the `www` namespace: **unreachable.** No `/collections/api/admin*`,
  `/collections/api/docs*`, `/collections/api/health*`,
  `/collections/admin*`, or `/collections/docs*` routes exist, and
  `src/middleware.ts` 404s them fail-closed anyway; none of the six routes
  expose legacy `/api/*`.
- On workers.dev (and any host where the whole Worker is at the root):
  legacy `/api/admin/*` and `/api/docs` remain Admin-assertion-gated
  exactly as before; `/api/health` remains the deployment probe.
