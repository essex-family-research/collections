/**
 * Pure HTML renderers for the Wills catalogue (lane A, tasks 2.1–2.4).
 *
 * String builders rather than DOM code so they run under `node --test`
 * without a browser, and so the generated markup can be inspected for
 * private-field leakage. All interpolated values pass through `esc()`.
 */

import { VIEWER_ATTR, centuryOf } from "../../lib/wills/contracts.ts";
import type {
  PublicWill,
  PublicApiErrorCode,
} from "../../lib/wills/contracts.ts";
import { iconSvg, occupationIconName } from "./icons.ts";
import type { IconName } from "./icons.ts";

/** HTML-escape text and attribute values. */
export function esc(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** `17` → "17th century"; handles 11th/12th/13th; null → "Date unknown". */
export function centuryLabel(century: number | null): string {
  if (century === null) return "Date unknown";
  const mod100 = century % 100;
  const suffix =
    mod100 >= 11 && mod100 <= 13
      ? "th"
      : century % 10 === 1
        ? "st"
        : century % 10 === 2
          ? "nd"
          : century % 10 === 3
            ? "rd"
            : "th";
  return `${century}${suffix} century`;
}

/** Facet value → option label: "unknown" → "Date unknown". */
export function centuryFacetLabel(value: string): string {
  if (value === "unknown") return "Date unknown";
  const n = Number(value);
  return Number.isInteger(n) ? centuryLabel(n) : value;
}

/** Display name: "Fairweather, Martha"; firstName may be null. */
export function fullName(w: PublicWill): string {
  return w.firstName ? `${w.surname}, ${w.firstName}` : w.surname;
}

function centuryFor(w: PublicWill): number | null {
  return w.century ?? centuryOf(w.year);
}

export function renderYearPill(w: PublicWill): string {
  return w.year === null ? "" : `<span class="w-year-pill">${w.year}</span>`;
}

interface ViewerButtonOptions {
  action: "view" | "download";
  label: string;
  icon: IconName;
  variant: "soft" | "primary";
  will: PublicWill;
}

/**
 * View/Download control handed to lane C: attributes come from VIEWER_ATTR
 * (data-wills-action / data-will-id / data-has-pdf). When `hasPdf` is false
 * the control renders disabled with a screen-reader explanation.
 */
export function viewerButton(options: ViewerButtonOptions): string {
  const { will } = options;
  const disabled = !will.hasPdf;
  const note = disabled
    ? `<span class="w-sr-only"> — no digitised PDF available for this record</span>`
    : "";
  const ariaDisabled = disabled ? ` aria-disabled="true"` : "";
  return (
    `<button type="button" class="w-btn w-btn-${options.variant}"` +
    ` ${VIEWER_ATTR.action}="${options.action}"` +
    ` ${VIEWER_ATTR.willId}="${esc(will.id)}"` +
    ` ${VIEWER_ATTR.hasPdf}="${will.hasPdf ? "true" : "false"}"` +
    `${disabled ? " disabled" : ""}${ariaDisabled}>` +
    iconSvg(options.icon, { size: 15 }) +
    ` ${esc(options.label)}${note}</button>`
  );
}

function copyReferenceButton(w: PublicWill): string {
  if (!w.reference) return "";
  return (
    `<button type="button" class="w-icon-btn" data-copy="${esc(w.reference)}"` +
    ` aria-label="Copy reference ${esc(w.reference)}">` +
    `<span class="w-copy-idle">${iconSvg("copy", { size: 14 })}</span>` +
    `<span class="w-copy-done">${iconSvg("check", { size: 14 })}</span>` +
    `</button>`
  );
}

function detailLinkButton(w: PublicWill): string {
  return (
    `<button type="button" class="w-btn w-btn-soft" data-open-detail="${esc(w.id)}"` +
    ` aria-haspopup="dialog">${iconSvg("eye", { size: 15 })} Details</button>`
  );
}

/** Grid card (mockup `WillCard`). */
export function renderCard(w: PublicWill): string {
  const name = fullName(w);
  const occ = w.occupation
    ? `<p class="w-occ">${iconSvg(occupationIconName(w.occupation), {
        size: 15,
        class: "w-occ-icon",
      })}<span>${esc(w.occupation)}</span></p>`
    : "";
  const place = [w.parish, w.county].filter(Boolean);
  const placeLine = place.length
    ? `<p class="w-place">${iconSvg("map-pin", { size: 15, class: "w-place-icon" })}` +
      `<span class="w-place-parish">${esc(w.parish ?? w.county)}</span>` +
      (w.parish && w.county
        ? `<span class="w-place-county"> · ${esc(w.county)}</span>`
        : "") +
      `</p>`
    : `<p class="w-place">${iconSvg("map-pin", {
        size: 15,
        class: "w-place-icon",
      })}<span class="w-place-county">Place not recorded</span></p>`;
  const badges =
    `<div class="w-badges">` +
    (w.archive
      ? `<span class="w-ref-badge">${iconSvg("archive", { size: 12 })} ${esc(w.archive)}</span>`
      : "") +
    (w.reference
      ? `<span class="w-ref w-mono" title="${esc(w.reference)}">${esc(w.reference)}</span>`
      : `<span class="w-ref">Reference not recorded</span>`) +
    copyReferenceButton(w) +
    `</div>`;

  return (
    `<article class="w-card">` +
    `<div class="w-card-head">` +
    `<h3 class="w-card-title"><button type="button" class="w-card-title-btn"` +
    ` data-open-detail="${esc(w.id)}" aria-haspopup="dialog">${esc(name)}</button></h3>` +
    renderYearPill(w) +
    `</div>` +
    occ +
    `<p class="w-century">${esc(centuryLabel(centuryFor(w)))}</p>` +
    `<div class="w-card-meta">${placeLine}${badges}</div>` +
    `<div class="w-card-actions">` +
    detailLinkButton(w) +
    viewerButton({
      action: "download",
      label: "Download",
      icon: "download",
      variant: "primary",
      will: w,
    }) +
    `</div>` +
    `</article>`
  );
}

/** Compact list row (mockup `WillRow`). */
export function renderRow(w: PublicWill): string {
  const name = fullName(w);
  const occ = w.occupation
    ? `<p class="w-row-occ">${iconSvg(occupationIconName(w.occupation), {
        size: 14,
        class: "w-occ-icon",
      })}${esc(w.occupation)}</p>`
    : "";
  const place = [w.parish, w.county].filter(Boolean).join(" · ");
  const ref = [w.archive, w.reference].filter(Boolean).join(" — ");
  return (
    `<article class="w-row">` +
    `<div class="w-row-main">` +
    `<h3 class="w-row-title"><button type="button" class="w-card-title-btn"` +
    ` data-open-detail="${esc(w.id)}" aria-haspopup="dialog">${esc(name)}</button></h3>` +
    occ +
    `</div>` +
    `<div class="w-row-year">` +
    `<div class="w-row-year-value">${w.year === null ? "—" : w.year}</div>` +
    `<div class="w-row-century">${esc(centuryLabel(centuryFor(w)))}</div>` +
    `</div>` +
    `<div class="w-row-place">${place ? esc(place) : "Place not recorded"}` +
    (ref ? `<div class="w-row-ref w-mono">${esc(ref)}</div>` : "") +
    `</div>` +
    `<div class="w-row-actions">` +
    detailLinkButton(w) +
    viewerButton({
      action: "download",
      label: "Download",
      icon: "download",
      variant: "primary",
      will: w,
    }) +
    `</div>` +
    `</article>`
  );
}

export function renderResults(
  items: PublicWill[],
  layout: "grid" | "list",
): string {
  const render = layout === "grid" ? renderCard : renderRow;
  return items.map(render).join("");
}

export function renderSkeleton(count = 6): string {
  return Array.from({ length: count }, () => '<div class="w-skel"></div>').join(
    "",
  );
}

/** Empty results panel (task 2.1/2.4). */
export function renderEmptyState(): string {
  return (
    `<span class="w-state-icon">${iconSvg("search", { size: 32 })}</span>` +
    `<p class="w-state-title">No wills match that search.</p>` +
    `<p class="w-state-text">Try a different spelling or fewer filters — ` +
    `or start again from the full catalogue.</p>` +
    `<button type="button" class="w-state-action" data-clear-all>` +
    iconSvg("reset", { size: 14 }) +
    ` Show all wills</button>`
  );
}

const ERROR_TITLES: Record<PublicApiErrorCode, string> = {
  invalid_request: "That search couldn’t be run.",
  rate_limited: "Too many searches — slow down a moment.",
  service_unavailable: "Search is temporarily unavailable.",
};

/** Retryable error panel for 400/429/503/network failures (task 2.4). */
export function renderErrorState(error: {
  code: PublicApiErrorCode;
  message: string;
  retryAfter?: number | null;
}): string {
  const icon: IconName = error.code === "rate_limited" ? "clock" : "alert";
  const retry =
    error.retryAfter !== null &&
    error.retryAfter !== undefined &&
    error.retryAfter > 0
      ? ` You can try again in about ${error.retryAfter} seconds.`
      : "";
  return (
    `<span class="w-state-icon">${iconSvg(icon, { size: 32 })}</span>` +
    `<p class="w-state-title">${esc(ERROR_TITLES[error.code])}</p>` +
    `<p class="w-state-text" data-error-message>${esc(error.message)}${esc(retry)}</p>` +
    `<button type="button" class="w-state-action" data-retry>` +
    iconSvg("reset", { size: 14 }) +
    ` Try again</button>`
  );
}

/** Deep-linked Will is unknown or unpublished in the exact public lookup. */
export function renderNotFoundState(): string {
  return (
    `<span class="w-state-icon">${iconSvg("help", { size: 32 })}</span>` +
    `<p class="w-state-title">This will isn’t available.</p>` +
    `<p class="w-state-text">The record may have moved or is no longer published. ` +
    `Close this panel to continue searching.</p>` +
    `<button type="button" class="w-state-action" data-detail-close>` +
    iconSvg("close", { size: 14 }) +
    ` Close</button>`
  );
}

/** Exact detail lookup failed; avoid reporting a temporary outage as missing. */
export function renderDetailUnavailableState(): string {
  return (
    `<span class="w-state-icon">${iconSvg("alert", { size: 32 })}</span>` +
    `<p class="w-state-title">This will could not be loaded.</p>` +
    `<p class="w-state-text">The catalogue is temporarily unavailable.</p>` +
    `<button type="button" class="w-state-action" data-retry-detail>` +
    iconSvg("reset", { size: 14 }) +
    ` Try again</button>`
  );
}

/** Detail dialog body (mockup `Detail`) with lane C viewer controls. */
export function renderDetail(w: PublicWill): string {
  const rows: Array<[string, string | null, boolean]> = [
    ["Surname", w.surname, false],
    ["First name", w.firstName, false],
    [
      "Year",
      w.year === null ? null : `${w.year} · ${centuryLabel(centuryFor(w))}`,
      false,
    ],
    ["Occupation / status", w.occupation, false],
    ["Parish", w.parish, false],
    ["County", w.county, false],
    ["Archive", w.archive, false],
    ["Reference", w.reference, true],
  ];
  const dl = rows
    .map(
      ([key, value, mono]) =>
        `<div class="w-dl-row"><dt>${esc(key)}</dt>` +
        `<dd${mono ? ' class="w-mono"' : ""}>${value === null ? "—" : esc(value)}</dd></div>`,
    )
    .join("");

  const subParts: string[] = [];
  if (w.year !== null) {
    subParts.push(
      `<span>${iconSvg("calendar", { size: 14, class: "w-occ-icon" })}${w.year}</span>`,
    );
  }
  if (w.occupation) {
    subParts.push(
      `<span>${iconSvg(occupationIconName(w.occupation), {
        size: 14,
        class: "w-occ-icon",
      })}${esc(w.occupation)}</span>`,
    );
  }
  const place = [w.parish, w.county].filter(Boolean).join(", ");
  if (place) {
    subParts.push(
      `<span>${iconSvg("map-pin", { size: 14, class: "w-occ-icon" })}${esc(place)}</span>`,
    );
  }

  const copyBtn = w.reference
    ? `<button type="button" class="w-btn w-btn-soft" data-copy="${esc(w.reference)}"` +
      ` aria-label="Copy reference ${esc(w.reference)}">` +
      `<span class="w-copy-idle">${iconSvg("copy", { size: 16 })}</span>` +
      `<span class="w-copy-done">${iconSvg("check", { size: 16 })}</span>` +
      `<span class="w-copy-label">Copy reference</span></button>`
    : "";

  const pdfNote = w.hasPdf
    ? ""
    : `<p class="w-detail-note">No digitised PDF is available for this record.</p>`;

  return (
    `<div class="w-detail-head">` +
    `<button type="button" class="w-detail-close" data-detail-close aria-label="Close">` +
    iconSvg("close", { size: 16 }) +
    `</button>` +
    `<h2 class="w-detail-title">${esc(fullName(w))}</h2>` +
    (subParts.length
      ? `<p class="w-detail-sub">${subParts.join("")}</p>`
      : "") +
    `</div>` +
    `<dl class="w-dl">${dl}</dl>` +
    `<div class="w-detail-actions">` +
    viewerButton({
      action: "view",
      label: "View PDF",
      icon: "eye",
      variant: "soft",
      will: w,
    }) +
    viewerButton({
      action: "download",
      label: "Download PDF",
      icon: "download",
      variant: "primary",
      will: w,
    }) +
    copyBtn +
    `</div>` +
    pdfNote
  );
}
