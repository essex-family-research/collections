/**
 * Collections thin chrome adapter over the pinned Shared Design System
 * artifacts (Phase 2). Markup, styles, navigation config, footer content and
 * interaction behaviour all come from src/generated/design-system/**; this
 * module only supplies collections-specific environment data:
 *
 * - same-origin auth/profile/community destinations (no preview worker URLs;
 *   /sign-in is served by the platform on the shared hostname);
 * - the real guest/member state from the SSR-verified identity header;
 * - the Collections trigger's current state on /maps and /wills.
 *
 * Session honesty: the signed identity carries only an opaque `sub`, `role`
 * and replay metadata — no display name or handle. `sub` is never rendered.
 * The shared renderer requires a non-empty display label for an authenticated
 * session, so collections uses the same truthful status label the local
 * menubar displayed ("Signed in") rather than fabricating a name. There is
 * no verified sign-out endpoint in collections; Sign Out navigates to the
 * account home (/community), exactly as the local menubar did.
 */
import {
  footerCss,
  menubarCss,
  menubarScript,
  renderFooter,
  renderMenubar,
} from "../generated/design-system/adapters/astro.mjs";

export type CollectionKey = "maps" | "wills";

const AUTH_BASE = {
  signUpUrl: "/wall/signup",
  profileUrl: "/wall/profile",
  communityUrl: "/community",
  signOutUrl: "/community",
} as const;

const MEMBER_DISPLAY_LABEL = "Signed in";

/**
 * Same-domain namespace (openspec/changes/same-domain-collections-namespace):
 * every browser-visible asset lives under /collections/* so www routing never
 * depends on root paths owned by static-page. The pinned canonical config
 * references the logo files at root; rewrite only those asset attributes in
 * the rendered output (generated artifacts stay byte-identical).
 */
const CANONICAL_LOGO_ASSETS = [
  "/wood-logo-288.webp",
  "/wood-logo-144.webp",
  "/logo-wood.svg",
] as const;

export function namespaceCollectionAssets(html: string): string {
  let out = html;
  for (const asset of CANONICAL_LOGO_ASSETS) {
    const namespaced = `/collections${asset}`;
    out = out
      .replaceAll(`"${asset}"`, `"${namespaced}"`)
      .replaceAll(`"${asset} `, `"${namespaced} `)
      .replaceAll(`, ${asset} `, `, ${namespaced} `)
      .replaceAll(`, ${asset}"`, `, ${namespaced}"`);
  }
  return out;
}

/** Path used inside the shared menubar/footer config (no trailing slash). */
function normalizedPath(pathname: string): string {
  const raw = String(pathname ?? "").split(/[?#]/)[0] ?? "/";
  if (raw.length > 1 && raw.endsWith("/")) return raw.slice(0, -1);
  return raw || "/";
}

export function collectionKey(pathname: string): CollectionKey | null {
  const path = normalizedPath(pathname);
  if (path === "/maps") return "maps";
  if (path === "/wills") return "wills";
  return null;
}

export function collectionAuth(returnTo: string) {
  return {
    signInUrl: `/sign-in?returnTo=${encodeURIComponent(returnTo)}`,
    ...AUTH_BASE,
  };
}

/**
 * The canonical navigation model only marks home/learning/mysteries active.
 * Collections hosts are collection pages, so mark the canonical Collections
 * trigger current and the matching canonical big link as the current page.
 * This only adds attributes to canonical output; it never replaces markup.
 */
export function markCollectionCurrent(html: string, key: CollectionKey | null): string {
  if (!key) return html;
  const trigger = '<button type="button" data-menu="collections"';
  let out = html;
  if (out.includes(trigger)) {
    out = out.replace(
      trigger,
      '<button type="button" class="current" aria-current="true" data-menu="collections"',
    );
  }
  const label = key === "maps" ? "Maps" : "Wills";
  const href = `/${key}/`;
  const bigLink = `<a class="big" href="${href}">${label}</a>`;
  if (out.includes(bigLink)) {
    out = out.replace(bigLink, `<a class="big" href="${href}" aria-current="page">${label}</a>`);
  }
  return out;
}

export interface CollectionsMenubarInput {
  pathname: string;
  member: boolean;
}

/** Render the canonical Menubar for a collections page (guest or member). */
export function renderCollectionsMenubar({ pathname, member }: CollectionsMenubarInput): string {
  const key = collectionKey(pathname);
  const returnTo = key ? `/${key}` : "/";
  const session = member
    ? { state: "authenticated", name: MEMBER_DISPLAY_LABEL }
    : { state: "guest" };
  const html = renderMenubar({
    pathname: normalizedPath(pathname),
    session,
    auth: collectionAuth(returnTo),
  });
  return namespaceCollectionAssets(markCollectionCurrent(html, key));
}

/** Canonical rendered Footer markup from the pinned design system config. */
export function renderCollectionsFooter(): string {
  return namespaceCollectionAssets(renderFooter({}));
}

export { footerCss, menubarCss, menubarScript };
