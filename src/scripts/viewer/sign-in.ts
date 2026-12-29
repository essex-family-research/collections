/**
 * Safe sign-in return construction (wills-access-ui, task 4.2).
 *
 * The client only ever produces same-origin `/wills` return paths that carry
 * the catalogue query/filter/sort state plus the Will ID and selected action.
 * Everything flows through the frozen `safeReturnPath`/`signInUrl` contracts;
 * external origins, protocol-relative URLs and unsupported paths are rejected
 * and fall back to the Wills landing page (`sign-in-return.json` fixture).
 */
import {
  WILLS_PAGE_PATH,
  WILLS_URL_PARAMS,
  safeReturnPath,
  signInUrl,
  type WillAction,
} from "../../lib/wills/contracts.ts";

/**
 * Catalogue state keys carried through sign-in, in URL order
 * (design: "Frontend and URL state" — preserve query/filter/sort).
 */
const STATE_KEYS = [
  WILLS_URL_PARAMS.query,
  WILLS_URL_PARAMS.parish,
  WILLS_URL_PARAMS.archive,
  WILLS_URL_PARAMS.century,
  WILLS_URL_PARAMS.sort,
  WILLS_URL_PARAMS.cursor,
] as const;

/**
 * Build the safe `/wills` return path for `willId` + `action` starting from the
 * current page target (`pathname + search`).
 *
 * Returns `null` whenever the target is not an allowlisted `/wills` path so
 * callers can fall back to the landing page — external origins
 * (`https://…`, `//…`), non-path strings and unsupported paths are rejected
 * rather than rewritten.
 */
export function buildWillReturnPath(
  target: string,
  willId: string,
  action: WillAction,
): string | null {
  if (typeof target !== "string" || target.length === 0) return null;
  if (!target.startsWith("/") || target.startsWith("//")) return null;

  const withoutHash = splitFragment(target);
  const queryStart = withoutHash.indexOf("?");
  const pathname = queryStart === -1 ? withoutHash : withoutHash.slice(0, queryStart);
  const search = queryStart === -1 ? "" : withoutHash.slice(queryStart + 1);

  // Astro prerendered routes commonly resolve `/wills` to `/wills/` in the
  // browser. Both are this same page; emit the contract's canonical `/wills`.
  if (pathname !== WILLS_PAGE_PATH && pathname !== `${WILLS_PAGE_PATH}/`)
    return null;
  if (typeof willId !== "string" || willId.length === 0) return null;
  if (action !== "view" && action !== "download") return null;

  const incoming = new URLSearchParams(search);
  const outgoing = new URLSearchParams();
  for (const key of STATE_KEYS) {
    const value = incoming.get(key);
    if (value !== null && value !== "") outgoing.set(key, value);
  }
  outgoing.set(WILLS_URL_PARAMS.will, willId);
  outgoing.set(WILLS_URL_PARAMS.action, action);

  // Final gate through the frozen contract (defense in depth).
  return safeReturnPath(`${WILLS_PAGE_PATH}?${outgoing.toString()}`);
}

/**
 * Sign-in URL for a Will + action. Non-allowlisted targets fall back to
 * `signInUrl(WILLS_PAGE_PATH)` → `/sign-in?returnTo=%2Fwills`.
 */
export function willSignInUrl(target: string, willId: string, action: WillAction): string {
  return signInUrl(buildWillReturnPath(target, willId, action) ?? WILLS_PAGE_PATH);
}

function splitFragment(target: string): string {
  const hash = target.indexOf("#");
  return hash === -1 ? target : target.slice(0, hash);
}
