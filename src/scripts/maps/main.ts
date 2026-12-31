/**
 * Maps catalogue + full-screen viewer (task 3.8).
 * Layout/controls follow docs/Maps.tar.gz mockup App.tsx; data is the real
 * public DTO from GET /collections/api/public/maps (browser same-domain
 * namespace; the legacy root-API route stays for service bindings). Guests
 * see published metadata and a
 * rights-evidenced blurred preview or a placeholder; View/Download invite
 * Community sign-in and return to the exact record. Members load the
 * original only through the member-gated /collections/api/maps/{id}/image
 * route.
 */

export interface PublicMap {
  id: string;
  kind: "MAP";
  title: string;
  date: string | null;
  place: string | null;
  archive: string | null;
  reference: string | null;
  collection: string | null;
  rights: string | null;
  status: "PUBLISHED";
  preview: "BLURRED" | "PLACEHOLDER";
  fileName: string | null;
  downloadRights: "MEMBERS_DOWNLOAD" | "VIEW_ONLY" | "PRIVATE";
}

interface Adjust { brightness: number; contrast: number; saturation: number; hue: number; sepia: number; grayscale: number }
const ORIGINAL: Adjust = { brightness: 100, contrast: 100, saturation: 100, hue: 0, sepia: 0, grayscale: 0 };
const PRESETS: { name: string; values: Adjust }[] = [
  { name: "Original", values: ORIGINAL },
  { name: "Sepia", values: { brightness: 105, contrast: 95, saturation: 70, hue: 0, sepia: 60, grayscale: 0 } },
  { name: "B&W", values: { brightness: 102, contrast: 112, saturation: 100, hue: 0, sepia: 0, grayscale: 100 } },
  { name: "Vivid", values: { brightness: 102, contrast: 110, saturation: 155, hue: 0, sepia: 0, grayscale: 0 } },
];

const $ = <T = HTMLElement>(sel: string): T => document.querySelector(sel) as T;
const member = document.body.dataset.member === "true";

export function yearOf(date: string | null): number | null {
  const m = date?.match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
  return m ? Number(m[1]) : null;
}
export function centuryLabel(date: string | null): string | null {
  const y = yearOf(date);
  if (!y) return null;
  const c = Math.floor((y - 1) / 100) + 1;
  const suffix = c % 10 === 1 && c % 100 !== 11 ? "st" : c % 10 === 2 && c % 100 !== 12 ? "nd" : c % 10 === 3 && c % 100 !== 13 ? "rd" : "th";
  return `${c}${suffix} century`;
}
export function signInUrl(mapId: string, action: "view" | "download"): string {
  // Auth ticket contract unchanged: returnTo stays the bare /maps path;
  // the canonical 308 (/maps -> /maps/) preserves the query on the way back.
  const returnTo = `/maps?map=${encodeURIComponent(mapId)}&action=${action}`;
  return `/sign-in?returnTo=${encodeURIComponent(returnTo)}`;
}
function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
const placeholderSvg = `<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.1 5.6 9 3 3.7 5.3a1 1 0 0 0-.7 1v13.1a.5.5 0 0 0 .7.5L9 17.6l6 2.7 5.3-2.3a1 1 0 0 0 .7-1V4.1a.5.5 0 0 0-.7-.5Z"/><path d="M9 3v14.6"/><path d="M15 5.3v15"/></svg>`;

let all: PublicMap[] = [];
let results: PublicMap[] = [];
let view: "grid" | "list" = "grid";

function placeholderHtml(): string {
  return `<span class="m-placeholder">${placeholderSvg}<span>Sign in to view this map</span></span>`;
}
function thumbHtml(m: PublicMap): string {
  if (member) return `<img data-thumb src="/collections/api/maps/${encodeURIComponent(m.id)}/image" alt="${esc(m.title)}" loading="lazy">`;
  if (m.preview === "BLURRED")
    return `<img data-thumb src="/collections/api/public/maps/${encodeURIComponent(m.id)}/blurred-preview" alt="${esc(m.title)}" loading="lazy">`;
  return placeholderHtml();
}
function metaLine(m: PublicMap): string {
  return [m.date, m.place].filter(Boolean).join(" · ");
}
function actionsHtml(m: PublicMap): string {
  const downloadDisabled = m.downloadRights !== "MEMBERS_DOWNLOAD";
  return `<button type="button" data-action="view" data-id="${esc(m.id)}">View ›</button>
    <button type="button" data-action="download" data-id="${esc(m.id)}"${downloadDisabled ? ' disabled aria-disabled="true" title="Download is not available for this map"' : ""}>Download ›</button>`;
}
function render() {
  const grid = $("#maps-grid");
  const list = $("#maps-list");
  const empty = $("#maps-empty");
  $("#maps-count").innerHTML = `<strong>${results.length}</strong> ${results.length === 1 ? "map" : "maps"}`;
  empty.hidden = results.length !== 0;
  grid.hidden = view !== "grid" || results.length === 0;
  list.hidden = view !== "list" || results.length === 0;
  grid.innerHTML = results.map((m) => `
    <article class="m-card" data-map-card="${esc(m.id)}">
      <button type="button" class="m-thumb" data-action="view" data-id="${esc(m.id)}" aria-label="View the whole map: ${esc(m.title)}">${thumbHtml(m)}</button>
      <div class="m-card-body">
        <h2>${esc(m.title)}</h2>
        <p class="m-card-meta">${esc(metaLine(m))}</p>
        <div class="m-card-actions">${actionsHtml(m)}</div>
      </div>
    </article>`).join("");
  list.innerHTML = results.map((m) => `
    <article class="m-row" data-map-card="${esc(m.id)}">
      <button type="button" class="m-row-thumb" data-action="view" data-id="${esc(m.id)}" aria-label="View the whole map: ${esc(m.title)}">${thumbHtml(m)}</button>
      <div class="m-row-body">
        <h2>${esc(m.title)}</h2>
        <p class="m-card-meta">${esc(metaLine(m))}</p>
        <div class="m-row-actions">${actionsHtml(m)}</div>
      </div>
    </article>`).join("");
}
function fillFilter(sel: string, label: string, values: (string | null)[]) {
  const el = $<HTMLSelectElement>(sel);
  const current = el.value;
  const uniq = [...new Set(values.filter((v): v is string => Boolean(v)))].sort((a, b) => a.localeCompare(b));
  el.innerHTML = [`All ${label}`, ...uniq].map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("");
  if ([...el.options].some((o) => o.value === current)) el.value = current;
}
function applyFilters() {
  const q = $<HTMLInputElement>("#map-search").value.trim().toLowerCase();
  const place = $<HTMLSelectElement>("#filter-place").value;
  const archive = $<HTMLSelectElement>("#filter-archive").value;
  const century = $<HTMLSelectElement>("#filter-century").value;
  const sort = $<HTMLSelectElement>("#filter-sort").value;
  results = all.filter((m) => {
    if (place !== "All places" && m.place !== place) return false;
    if (archive !== "All archives" && m.archive !== archive) return false;
    if (century !== "All centuries" && centuryLabel(m.date) !== century) return false;
    if (q) {
      const hay = [m.title, m.place, m.archive, m.reference, m.collection, m.date].filter(Boolean).join(" ").toLowerCase();
      if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  results.sort((a, b) =>
    sort === "Oldest first" ? (yearOf(a.date) ?? 9999) - (yearOf(b.date) ?? 9999) || a.title.localeCompare(b.title)
    : sort === "Newest first" ? (yearOf(b.date) ?? 0) - (yearOf(a.date) ?? 0) || a.title.localeCompare(b.title)
    : a.title.localeCompare(b.title));
  render();
}
function clearAll() {
  $<HTMLInputElement>("#map-search").value = "";
  $("#map-clear").hidden = true;
  for (const sel of ["#filter-place", "#filter-archive", "#filter-century"]) $<HTMLSelectElement>(sel).selectedIndex = 0;
  applyFilters();
}

/* ---------------- Viewer ---------------- */
let openIndex = -1;
let scale = 1, rotation = 0, pan = { x: 0, y: 0 };
let adjust: Adjust = { ...ORIGINAL };
let preset: string | null = "Original";
let natural: { w: number; h: number } | null = null;

function currentMap(): PublicMap | null { return results[openIndex] ?? null; }
function resetViewerState() {
  scale = 1; rotation = 0; pan = { x: 0, y: 0 };
  adjust = { ...ORIGINAL }; preset = "Original"; natural = null;
  $("#viewer-details").hidden = true;
  $("#viewer-adjust").hidden = true;
  $<HTMLButtonElement>("#viewer-details-btn").setAttribute("aria-pressed", "false");
  $<HTMLButtonElement>("#viewer-adjust-btn").setAttribute("aria-pressed", "false");
}
function paintViewer() {
  const m = currentMap();
  if (!m) return;
  $("#viewer-title").textContent = m.title;
  $("#viewer-subtitle").textContent = metaLine(m);
  const img = $<HTMLImageElement>("#viewer-img");
  const src = `/collections/api/maps/${encodeURIComponent(m.id)}/image`;
  if (img.getAttribute("src") !== src) img.src = src;
  img.alt = m.title;
  const fields: [string, string | null][] = [
    ["Title", m.title], ["Date", m.date], ["Place", m.place], ["Archive", m.archive],
    ["Reference", m.reference], ["Collection", m.collection], ["Rights", m.rights],
  ];
  $("#viewer-details-fields").innerHTML = fields.map(([k, v]) =>
    `<div class="m-field"><dt>${k}</dt><dd>${esc(v ?? "To be confirmed")}</dd></div>`).join("");
  $("#viewer-filename").textContent = m.fileName ?? "";
  const downloadBtn = $<HTMLButtonElement>("#viewer-download");
  downloadBtn.disabled = m.downloadRights !== "MEMBERS_DOWNLOAD";
  downloadBtn.setAttribute("aria-disabled", String(downloadBtn.disabled));
  // Fit: shrink so the whole sheet stays inside the frame at any rotation.
  let fit = 1;
  const stage = $("#viewer-stage");
  if (natural && stage.clientWidth > 0 && stage.clientHeight > 0) {
    const ratio = natural.w / natural.h;
    const baseW = Math.min(stage.clientWidth, stage.clientHeight * ratio);
    const baseH = baseW / ratio;
    const rad = (rotation * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    fit = Math.min(1, stage.clientWidth / (baseW * cos + baseH * sin), stage.clientHeight / (baseW * sin + baseH * cos));
  }
  img.style.transform = `translate(${pan.x}px, ${pan.y}px) rotate(${rotation}deg) scale(${scale * fit})`;
  img.style.filter = `brightness(${adjust.brightness}%) contrast(${adjust.contrast}%) saturate(${adjust.saturation}%) hue-rotate(${adjust.hue}deg) sepia(${adjust.sepia}%) grayscale(${adjust.grayscale}%)`;
  $("#zoom-label").textContent = `${Math.round(scale * 100)}%`;
  $("#rotation-label").textContent = `${Math.round(rotation)}°`;
  $("#viewer-stage-wrap").style.touchAction = scale > 1 ? "none" : "pan-y";
  for (const p of document.querySelectorAll<HTMLButtonElement>("[data-preset]"))
    p.setAttribute("aria-pressed", String(p.dataset.preset === preset));
  const sliders: [string, number, string][] = [
    ["rotate", rotation, `${Math.round(rotation)}°`],
    ["brightness", adjust.brightness, `${adjust.brightness}%`],
    ["contrast", adjust.contrast, `${adjust.contrast}%`],
    ["saturation", adjust.saturation, `${adjust.saturation}%`],
    ["colour", adjust.hue, `${adjust.hue}°`],
  ];
  for (const [name, value, display] of sliders) {
    const input = $<HTMLInputElement>(`#slider-${name}`);
    if (document.activeElement !== input) input.value = String(value);
    $(`#slider-${name}-value`).textContent = display;
  }
}
let lastFocused: HTMLElement | null = null;
function openViewer(id: string) {
  const idx = results.findIndex((m) => m.id === id);
  if (idx < 0) return;
  lastFocused = document.activeElement as HTMLElement | null;
  openIndex = idx;
  resetViewerState();
  $("#viewer").hidden = false;
  document.body.style.overflow = "hidden";
  paintViewer();
  $<HTMLButtonElement>("#viewer-close").focus();
}
function closeViewer() {
  $("#viewer").hidden = true;
  openIndex = -1;
  document.body.style.overflow = "";
  lastFocused?.focus?.();
  lastFocused = null;
}
function stepViewer(delta: number) {
  if (!results.length) return;
  openIndex = (openIndex + delta + results.length) % results.length;
  resetViewerState();
  paintViewer();
}
function zoom(next: number) {
  scale = Math.min(4, Math.max(0.5, Math.round(next * 100) / 100));
  paintViewer();
}
function rotateBy(deg: number) {
  rotation = ((rotation + deg) % 360 + 360) % 360;
  paintViewer();
}
function downloadMap(m: PublicMap) {
  if (m.downloadRights !== "MEMBERS_DOWNLOAD") return;
  const a = document.createElement("a");
  a.href = `/collections/api/maps/${encodeURIComponent(m.id)}/download`;
  if (m.fileName) a.download = m.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
function handleAction(action: string, id: string) {
  const m = all.find((x) => x.id === id);
  if (!m) return;
  if (!member) { window.location.href = signInUrl(id, action === "download" ? "download" : "view"); return; }
  if (action === "download") downloadMap(m);
  else openViewer(id);
}

function bind() {
  const search = $<HTMLInputElement>("#map-search");
  search.addEventListener("input", () => { $("#map-clear").hidden = !search.value; applyFilters(); });
  $("#map-clear").addEventListener("click", () => { search.value = ""; $("#map-clear").hidden = true; applyFilters(); search.focus(); });
  $("#map-search-btn").addEventListener("click", () => { applyFilters(); $("#results").scrollIntoView({ behavior: "smooth" }); });
  $("#map-search-focus").addEventListener("click", () => search.focus());
  for (const sel of ["#filter-place", "#filter-archive", "#filter-century", "#filter-sort"])
    $(sel).addEventListener("change", applyFilters);
  $("#layout-grid").addEventListener("click", () => setView("grid"));
  $("#layout-list").addEventListener("click", () => setView("list"));
  $("#maps-clear-all").addEventListener("click", clearAll);
  document.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-action]");
    if (btn?.dataset.action && btn.dataset.id) handleAction(btn.dataset.action, btn.dataset.id);
  });

  $("#viewer-close").addEventListener("click", closeViewer);
  $("#viewer-prev").addEventListener("click", () => stepViewer(-1));
  $("#viewer-next").addEventListener("click", () => stepViewer(1));
  $("#viewer-download").addEventListener("click", () => { const m = currentMap(); if (m) downloadMap(m); });
  $("#viewer-details-btn").addEventListener("click", (e) => {
    const panel = $("#viewer-details");
    panel.hidden = !panel.hidden;
    (e.currentTarget as HTMLElement).setAttribute("aria-pressed", String(!panel.hidden));
  });
  $("#viewer-adjust-btn").addEventListener("click", (e) => {
    const panel = $("#viewer-adjust");
    panel.hidden = !panel.hidden;
    (e.currentTarget as HTMLElement).setAttribute("aria-pressed", String(!panel.hidden));
  });
  $("#zoom-out").addEventListener("click", () => zoom(scale - 0.25));
  $("#zoom-in").addEventListener("click", () => zoom(scale + 0.25));
  $("#zoom-reset").addEventListener("click", () => zoom(1));
  $("#rotate-left").addEventListener("click", () => rotateBy(-90));
  $("#rotate-right").addEventListener("click", () => rotateBy(90));
  $("#rotation-reset").addEventListener("click", () => { rotation = 0; paintViewer(); });
  $("#viewer-fit").addEventListener("click", () => { scale = 1; rotation = 0; pan = { x: 0, y: 0 }; paintViewer(); });
  $("#adjust-reset").addEventListener("click", () => { adjust = { ...ORIGINAL }; preset = "Original"; rotation = 0; paintViewer(); });
  for (const p of document.querySelectorAll<HTMLButtonElement>("[data-preset]"))
    p.addEventListener("click", () => {
      const found = PRESETS.find((x) => x.name === p.dataset.preset);
      if (found) { adjust = { ...found.values }; preset = found.name; paintViewer(); }
    });
  const sliderBind: [string, (v: number) => void][] = [
    ["rotate", (v) => { rotation = v % 360; }],
    ["brightness", (v) => { adjust.brightness = v; preset = null; }],
    ["contrast", (v) => { adjust.contrast = v; preset = null; }],
    ["saturation", (v) => { adjust.saturation = v; preset = null; }],
    ["colour", (v) => { adjust.hue = v; preset = null; }],
  ];
  for (const [name, fn] of sliderBind)
    $<HTMLInputElement>(`#slider-${name}`).addEventListener("input", (e) => { fn(Number((e.target as HTMLInputElement).value)); paintViewer(); });

  const wrap = $("#viewer-stage-wrap");
  let drag: { startX: number; startY: number; panX: number; panY: number } | null = null;
  wrap.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement).closest(".m-toolbar,.m-details,.m-adjust")) return;
    drag = { startX: e.clientX, startY: e.clientY, panX: pan.x, panY: pan.y };
    wrap.setPointerCapture(e.pointerId);
  });
  wrap.addEventListener("pointermove", (e) => {
    if (!drag) return;
    pan = { x: drag.panX + e.clientX - drag.startX, y: drag.panY + e.clientY - drag.startY };
    paintViewer();
  });
  wrap.addEventListener("pointerup", () => { drag = null; });
  wrap.addEventListener("pointercancel", () => { drag = null; });
  wrap.addEventListener("wheel", (e) => {
    if ((e.target as HTMLElement).closest(".m-toolbar,.m-details,.m-adjust")) return;
    e.preventDefault();
    zoom(scale * (e.deltaY < 0 ? 1.1 : 0.9));
  }, { passive: false });
  wrap.addEventListener("dblclick", (e) => {
    if ((e.target as HTMLElement).closest(".m-toolbar,.m-details,.m-adjust")) return;
    zoom(scale > 1 ? 1 : 2);
  });
  $<HTMLImageElement>("#viewer-img").addEventListener("load", (e) => {
    const img = e.currentTarget as HTMLImageElement;
    natural = { w: img.naturalWidth, h: img.naturalHeight };
    paintViewer();
  });
  window.addEventListener("resize", () => { if (openIndex >= 0) paintViewer(); });
  // Member thumbnail denied (403 PRIVATE / rights) or blurred missing:
  // swap the broken image for the placeholder, never a broken-image icon.
  document.addEventListener("error", (e) => {
    const img = e.target as HTMLElement;
    if (img instanceof HTMLImageElement && img.hasAttribute("data-thumb"))
      img.outerHTML = placeholderHtml();
  }, true);
  window.addEventListener("keydown", (e) => {
    if (openIndex < 0) return;
    if (e.key === "Escape") closeViewer();
    else if (e.key === "ArrowLeft") stepViewer(-1);
    else if (e.key === "ArrowRight") stepViewer(1);
    else if (e.key === "Tab") {
      // Focus trap: keep Tab cycling inside the modal viewer.
      const focusable = [...$("#viewer").querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
        .filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      else if (!focusable.includes(document.activeElement as HTMLElement)) { e.preventDefault(); first.focus(); }
    }
  });
}
function setView(next: "grid" | "list") {
  view = next;
  $("#layout-grid").setAttribute("aria-pressed", String(next === "grid"));
  $("#layout-list").setAttribute("aria-pressed", String(next === "list"));
  render();
}

async function load() {
  bind();
  const status = $("#maps-status");
  try {
    // Follow nextCursor past the first 100 (page cap is a safety bound,
    // ~5000 maps; dedupe guards against a shifting catalogue).
    const seen = new Set<string>();
    const collected: PublicMap[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 50; page++) {
      const url = cursor
        ? `/collections/api/public/maps?limit=100&cursor=${encodeURIComponent(cursor)}`
        : "/collections/api/public/maps?limit=100";
      const res = await fetch(url, { headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(String(res.status));
      const body = await res.json() as { items: PublicMap[]; nextCursor: string | null };
      for (const item of Array.isArray(body.items) ? body.items : [])
        if (!seen.has(item.id)) { seen.add(item.id); collected.push(item); }
      cursor = typeof body.nextCursor === "string" && body.nextCursor ? body.nextCursor : null;
      if (!cursor) break;
    }
    all = collected;
    status.hidden = true;
  } catch {
    all = [];
    status.hidden = false;
    status.textContent = "Maps are temporarily unavailable. Please try again shortly.";
  }
  fillFilter("#filter-place", "places", all.map((m) => m.place));
  fillFilter("#filter-archive", "archives", all.map((m) => m.archive));
  fillFilter("#filter-century", "centuries", all.map((m) => centuryLabel(m.date)));
  applyFilters();
  // Return from Community sign-in: open/download the exact record.
  const params = new URLSearchParams(window.location.search);
  const mapId = params.get("map");
  const action = params.get("action");
  if (mapId && member && all.some((m) => m.id === mapId)) {
    if (action === "download") downloadMap(all.find((m) => m.id === mapId)!);
    else openViewer(mapId);
  }
}

if (typeof document !== "undefined") void load();
