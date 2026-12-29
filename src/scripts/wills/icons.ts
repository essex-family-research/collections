/**
 * Local SVG icon set for the Wills catalogue (lane A, task 2.1).
 *
 * Hand-drawn approximations of the lucide glyphs used by the mockup.
 * Local inline SVG only — no icon package, no remote assets.
 */

export type IconName =
  | "search"
  | "close"
  | "chevron-down"
  | "arrow-right"
  | "copy"
  | "check"
  | "reset"
  | "map-pin"
  | "archive"
  | "calendar"
  | "eye"
  | "download"
  | "list"
  | "grid"
  | "user"
  | "store"
  | "hammer"
  | "wheat"
  | "sprout"
  | "scroll"
  | "help"
  | "alert"
  | "clock";

/** Inner markup only; always drawn 24×24 with stroke="currentColor". */
const ICON_PATHS: Record<IconName, string> = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  "chevron-down": '<path d="m6 9 6 6 6-6"/>',
  "arrow-right": '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  reset: '<path d="M3 12a9 9 0 1 0 2.64-6.36L3 8"/><path d="M3 3v5h5"/>',
  "map-pin":
    '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  archive:
    '<rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/>',
  calendar:
    '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  list: '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/>',
  store:
    '<path d="m3 9 1.5-5h15L21 9"/><path d="M5 9v11h14V9"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/>',
  hammer:
    '<path d="m15 12-8.5 8.5a2.12 2.12 0 0 1-3-3L12 9"/><path d="M17.64 6.36 14 2.72l-2 2 3.64 3.64"/><path d="m12 5 7 7 2-2-7-7z"/>',
  wheat:
    '<path d="M12 22V8"/><path d="M12 12c-3 0-5-2-5-5 3 0 5 2 5 5Z"/><path d="M12 12c3 0 5-2 5-5-3 0-5 2-5 5Z"/><path d="M12 18c-3 0-5-2-5-5 3 0 5 2 5 5Z"/><path d="M12 18c3 0 5-2 5-5-3 0-5 2-5 5Z"/>',
  sprout:
    '<path d="M12 21v-8"/><path d="M12 13C12 9 9 6 5 6c0 4 3 7 7 7Z"/><path d="M12 13c0-4 3-7 7-7 0 4-3 7-7 7Z"/>',
  scroll:
    '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6"/><path d="M9 12h6"/><path d="M9 16h4"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.25c-.7.36-1.1.9-1.1 1.75"/><path d="M12 17h.01"/>',
  alert:
    '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};

export interface IconOptions {
  size?: number;
  class?: string;
}

/** Inline SVG markup; decorative (aria-hidden) by design. */
export function iconSvg(name: IconName, options: IconOptions = {}): string {
  const size = options.size ?? 16;
  const cls = options.class ? ` class="${options.class}"` : "";
  return (
    `<svg${cls} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" ` +
    'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" ' +
    'stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    ICON_PATHS[name] +
    "</svg>"
  );
}

/**
 * Occupation/status → icon, mirroring the mockup's `occupationIcon()` with
 * hand-drawn glyphs (the mockup used lucide components).
 */
export function occupationIconName(occupation: string | null): IconName {
  if (!occupation) return "user";
  const o = occupation.toLowerCase();
  if (o.includes("shopkeeper")) return "store";
  if (o.includes("blacksmith")) return "hammer";
  if (o.includes("butcher")) return "hammer";
  if (o.includes("yeoman") || o.includes("farmer")) return "wheat";
  if (o.includes("husbandman")) return "sprout";
  if (o.includes("nuncupative")) return "scroll";
  if (o.includes("not mentioned")) return "help";
  return "user";
}
