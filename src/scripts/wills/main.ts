/**
 * `/wills` page controller (lane A, tasks 2.1–2.4).
 *
 * Vanilla TypeScript — no framework. Responsibilities:
 *  - parse/normalize shareable URL state (`url-state.ts`) incl. deep links
 *  - fetch search + facets behind `api.ts` (mockable via injected fetch)
 *  - render cards/list/detail/empty/error states (`render.ts`)
 *  - history: detail open pushes, Escape/Back close via popstate
 *  - aria-live announcements, copy-reference confirmation, pagination
 *  - hand View/Download controls to lane C via `initWillViewer`
 */

import "../menubar.ts";

import {
  SEARCH_DEFAULT_LIMIT,
  defaultSort,
  isSortKey,
} from "../../lib/wills/contracts.ts";
import type {
  FacetsResponse,
  FacetValue,
  PublicWill,
} from "../../lib/wills/contracts.ts";
import { fetchFacets, lookupWill, searchWills } from "./api.ts";
import type { WillsApiError } from "./api.ts";
import {
  catalogueEquals,
  hasActiveFilters,
  parseUrlState,
  sanitizeQ,
  serializeUrlState,
} from "./url-state.ts";
import type { UrlState } from "./url-state.ts";
import {
  centuryFacetLabel,
  esc,
  fullName,
  renderDetail,
  renderDetailUnavailableState,
  renderEmptyState,
  renderErrorState,
  renderNotFoundState,
  renderResults,
} from "./render.ts";
import { initWillViewer } from "../viewer/index.ts";

interface WillsElements {
  form: HTMLFormElement;
  input: HTMLInputElement;
  clearQuery: HTMLButtonElement;
  count: HTMLParagraphElement;
  clearFilters: HTMLButtonElement;
  status: HTMLParagraphElement;
  region: HTMLElement;
  skeleton: HTMLElement;
  statePanel: HTMLElement;
  results: HTMLElement;
  pager: HTMLElement;
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  pageInfo: HTMLElement;
  parish: HTMLSelectElement;
  archive: HTMLSelectElement;
  century: HTMLSelectElement;
  sort: HTMLSelectElement;
  layoutList: HTMLButtonElement;
  layoutGrid: HTMLButtonElement;
  detail: HTMLDialogElement;
}

type FilterKey = "parish" | "archive" | "century";
type Layout = "grid" | "list";

const DEBOUNCE_MS = 350;
const ANNOUNCE_MS = 60;

let initialised = false;
let els!: WillsElements;
let state!: UrlState;
let layout: Layout = "grid";
let items: PublicWill[] = [];
let nextCursor: string | null = null;
let total = 0;
let cursorStack: string[] = [];
let searchSeq = 0;
let detailSeq = 0;
let searchController: AbortController | null = null;
let announceTimer: number | undefined;
let debounceTimer: number | undefined;
let hasRendered = false;
let facets: FacetsResponse | null = null;

function el<T>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`wills page: missing required element #${id}`);
  return node as unknown as T;
}

function collectElements(): WillsElements {
  return {
    form: el<HTMLFormElement>("wills-search-form"),
    input: el<HTMLInputElement>("wills-query"),
    clearQuery: el<HTMLButtonElement>("wills-clear-query"),
    count: el<HTMLParagraphElement>("wills-count"),
    clearFilters: el<HTMLButtonElement>("wills-clear-filters"),
    status: el<HTMLParagraphElement>("wills-status"),
    region: el("w-results-region"),
    skeleton: el("wills-skeleton"),
    statePanel: el("wills-state"),
    results: el("wills-results"),
    pager: el("wills-pager"),
    prev: el<HTMLButtonElement>("wills-prev"),
    next: el<HTMLButtonElement>("wills-next"),
    pageInfo: el("wills-page-info"),
    parish: el<HTMLSelectElement>("wills-parish"),
    archive: el<HTMLSelectElement>("wills-archive"),
    century: el<HTMLSelectElement>("wills-century"),
    sort: el<HTMLSelectElement>("wills-sort"),
    layoutList: el<HTMLButtonElement>("wills-layout-list"),
    layoutGrid: el<HTMLButtonElement>("wills-layout-grid"),
    detail: el<HTMLDialogElement>("wills-detail"),
  };
}

/* ------------------------------- announcements ---------------------------- */

function announce(message: string): void {
  if (announceTimer !== undefined) window.clearTimeout(announceTimer);
  els.status.textContent = "";
  announceTimer = window.setTimeout(() => {
    els.status.textContent = message;
    announceTimer = undefined;
  }, ANNOUNCE_MS);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/* -------------------------------- URL state ------------------------------- */

function replaceStateUrl(mode: "replace" | "push" = "replace"): void {
  const url = `${location.pathname}${serializeUrlState(state)}`;
  const historyState = { cursors: [...cursorStack] };
  if (mode === "push") history.pushState(historyState, "", url);
  else history.replaceState(historyState, "", url);
}

function cursorStackFromHistory(): string[] {
  if (state.cursor === "") return [];
  const raw: unknown =
    history.state && (history.state as { cursors?: unknown }).cursors;
  if (
    Array.isArray(raw) &&
    raw.length > 0 &&
    raw.every((entry) => typeof entry === "string") &&
    raw[raw.length - 1] === state.cursor
  ) {
    return raw as string[];
  }
  return [state.cursor];
}

function resetPage(): void {
  state.cursor = "";
  cursorStack = [];
}

function cancelDebounce(): void {
  if (debounceTimer !== undefined) {
    window.clearTimeout(debounceTimer);
    debounceTimer = undefined;
  }
}

/* ------------------------------- UI sync/render --------------------------- */

function syncQueryAffordances(typed: string): void {
  els.clearQuery.hidden = typed.length === 0;
  const trimmed = typed.trim();
  document.querySelectorAll<HTMLButtonElement>(".w-chip").forEach((chip) => {
    chip.setAttribute(
      "aria-pressed",
      String((chip.dataset.chip ?? "") === trimmed),
    );
  });
}

function syncControls(updateInput = true): void {
  if (updateInput) els.input.value = state.q;
  syncQueryAffordances(updateInput ? state.q : els.input.value);
  els.parish.value = state.parish;
  els.archive.value = state.archive;
  els.century.value = state.century;
  els.sort.value = state.sort;
  const relevance = els.sort.querySelector<HTMLOptionElement>(
    'option[value="relevance"]',
  );
  if (relevance) relevance.disabled = state.q === "";
  els.layoutList.setAttribute("aria-pressed", String(layout === "list"));
  els.layoutGrid.setAttribute("aria-pressed", String(layout === "grid"));
  els.clearFilters.hidden = !hasActiveFilters(state);
}

function populateFacetSelect(
  select: HTMLSelectElement,
  values: FacetValue[],
  allLabel: string,
  current: string,
  labelFn: (value: string) => string,
): void {
  const options = [`<option value="">${esc(allLabel)}</option>`];
  for (const facet of values) {
    const label = `${labelFn(facet.value)} (${facet.count})`;
    options.push(`<option value="${esc(facet.value)}">${esc(label)}</option>`);
  }
  if (current && !values.some((facet) => facet.value === current)) {
    options.push(
      `<option value="${esc(current)}">${esc(labelFn(current))}</option>`,
    );
  }
  select.innerHTML = options.join("");
  select.value = current;
}

function applyFacetsToControls(): void {
  populateFacetSelect(
    els.parish,
    facets?.parish ?? [],
    "All parishes",
    state.parish,
    (v) => v,
  );
  populateFacetSelect(
    els.archive,
    facets?.archive ?? [],
    "All archives",
    state.archive,
    (v) => v,
  );
  populateFacetSelect(
    els.century,
    facets?.century ?? [],
    "All centuries",
    state.century,
    centuryFacetLabel,
  );
}

async function loadFacets(): Promise<void> {
  const result = await fetchFacets();
  if (!result.ok) return; // filters degrade to "All" + the current value
  facets = result.data;
  applyFacetsToControls();
}

function showLoading(): void {
  els.results.hidden = true;
  els.statePanel.hidden = true;
  els.skeleton.hidden = false;
  els.pager.hidden = true;
  els.region.setAttribute("aria-busy", "true");
}

function countMessage(): string {
  const page = cursorStack.length > 0 ? `Page ${cursorStack.length + 1}. ` : "";
  if (total === 0) return `${page}No wills found.`;
  return `${page}${total} ${total === 1 ? "will" : "wills"} found.`;
}

function renderCount(): void {
  els.count.innerHTML = `<strong>${total}</strong> ${total === 1 ? "will" : "wills"} found`;
  els.clearFilters.hidden = !hasActiveFilters(state);
}

function updatePager(): void {
  els.prev.disabled = cursorStack.length === 0;
  els.next.disabled = nextCursor === null;
  els.pager.hidden = cursorStack.length === 0 && nextCursor === null;
  els.pageInfo.textContent = `Page ${cursorStack.length + 1}`;
}

function showResults(): void {
  hasRendered = true;
  els.skeleton.hidden = true;
  els.statePanel.hidden = true;
  els.statePanel.replaceChildren();
  els.region.setAttribute("aria-busy", "false");
  els.results.className =
    layout === "grid" ? "w-results w-grid" : "w-results w-list";
  els.results.innerHTML = renderResults(items, layout);
  els.results.hidden = items.length === 0;
  if (items.length === 0) {
    els.statePanel.innerHTML = renderEmptyState();
    els.statePanel.hidden = false;
  }
  renderCount();
  updatePager();
  announce(countMessage());
}

function showError(error: WillsApiError): void {
  hasRendered = false;
  els.skeleton.hidden = true;
  els.results.hidden = true;
  els.results.replaceChildren();
  els.statePanel.innerHTML = renderErrorState(error);
  els.statePanel.hidden = false;
  els.pager.hidden = true;
  els.region.setAttribute("aria-busy", "false");
  els.count.textContent = "";
  els.clearFilters.hidden = !hasActiveFilters(state);
  announce(error.message);
}

function fetchWithSignal(signal: AbortSignal) {
  return (input: string, init?: RequestInit): Promise<Response> =>
    fetch(input, { ...init, signal });
}

async function runSearch(): Promise<void> {
  const seq = ++searchSeq;
  searchController?.abort();
  const controller = new AbortController();
  searchController = controller;
  showLoading();
  try {
    const result = await searchWills(
      {
        q: state.q,
        parish: state.parish,
        archive: state.archive,
        century: state.century,
        sort: state.sort,
        cursor: state.cursor,
        limit: SEARCH_DEFAULT_LIMIT,
      },
      fetchWithSignal(controller.signal),
    );
    if (seq !== searchSeq) return;
    if (!result.ok) {
      showError(result.error);
      return;
    }
    items = result.data.items;
    nextCursor = result.data.nextCursor;
    total = result.data.total;
    showResults();
  } catch (error) {
    if (seq !== searchSeq) return;
    if (error instanceof Error && error.name === "AbortError") return;
    showError({
      status: 503,
      code: "service_unavailable",
      message: "Search is temporarily unavailable.",
      retryAfter: null,
    });
  }
}

/* -------------------------------- interactions ---------------------------- */

function scrollToResults(): void {
  const target = document.getElementById("results");
  if (!target) return;
  target.scrollIntoView({
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
}

function applyQuery(raw: string, options: { scroll?: boolean } = {}): void {
  const q = sanitizeQ(raw);
  const sortWasDefault = state.sort === defaultSort(state.q);
  const changed = q !== state.q;
  state.q = q;
  if (sortWasDefault || (q === "" && state.sort === "relevance")) {
    state.sort = defaultSort(q);
  }
  resetPage();
  syncControls(false);
  if (changed) {
    replaceStateUrl();
    void runSearch();
  } else {
    els.input.value = q; // normalize display (submit/chips) without a refetch
  }
  if (options.scroll) scrollToResults();
}

function setFilter(key: FilterKey, value: string): void {
  state[key] = value;
  resetPage();
  syncControls(false);
  replaceStateUrl();
  void runSearch();
}

function setSort(value: string): void {
  if (!isSortKey(value)) return;
  state.sort = value;
  resetPage();
  syncControls(false);
  replaceStateUrl();
  void runSearch();
}

function clearAll(): void {
  cancelDebounce();
  state.q = "";
  state.parish = "";
  state.archive = "";
  state.century = "";
  if (state.sort === "relevance") state.sort = defaultSort("");
  resetPage();
  els.input.value = "";
  syncControls();
  replaceStateUrl();
  void runSearch();
}

function setLayout(next: Layout): void {
  layout = next;
  els.layoutList.setAttribute("aria-pressed", String(next === "list"));
  els.layoutGrid.setAttribute("aria-pressed", String(next === "grid"));
  if (hasRendered && !els.results.hidden) {
    els.results.className =
      next === "grid" ? "w-results w-grid" : "w-results w-list";
    els.results.innerHTML = renderResults(items, next);
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard permission denied — fall back below.
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

async function copyFrom(button: HTMLElement): Promise<void> {
  const text = button.dataset.copy ?? "";
  if (!text) return;
  const copied = await copyText(text);
  if (!copied) {
    announce(
      "Could not copy the reference — select the text and copy manually.",
    );
    return;
  }
  button.dataset.copied = "true";
  const label = button.querySelector(".w-copy-label");
  const original = label ? label.textContent : null;
  if (label) label.textContent = "Copied";
  window.setTimeout(() => {
    delete button.dataset.copied;
    if (label && original !== null) label.textContent = original;
  }, 1600);
  announce("Reference copied.");
}

/* ---------------------------------- detail -------------------------------- */

async function resolveWill(id: string): Promise<PublicWill | "unavailable" | null> {
  const local = items.find((will) => will.id === id);
  if (local) return local;
  const result = await lookupWill(id);
  return result.ok
    ? (result.data.items.find((will) => will.id === id) ?? null)
    : "unavailable";
}

function showDetailDialog(will: PublicWill | "unavailable" | null): void {
  if (will === "unavailable") {
    els.detail.innerHTML = renderDetailUnavailableState();
    els.detail.setAttribute("aria-label", "Will unavailable");
  } else if (will) {
    els.detail.innerHTML = renderDetail(will);
    els.detail.setAttribute("aria-label", fullName(will));
  } else {
    els.detail.innerHTML = renderNotFoundState();
    els.detail.setAttribute("aria-label", "Will not found");
  }
  if (!els.detail.open) els.detail.showModal();
}

async function openDetail(
  id: string,
  options: { push: boolean },
): Promise<void> {
  if (!id) return;
  const seq = ++detailSeq;
  if (options.push && state.will !== id) {
    state.will = id;
    state.action = null;
    replaceStateUrl("push");
  }
  const will = await resolveWill(id);
  if (seq !== detailSeq) return;
  showDetailDialog(will);
}

function closeDetail(): void {
  if (els.detail.open) els.detail.close();
}

/**
 * Escape/Close button: leave through history so URL and dialog stay in sync
 * (the detail entry was always pushed by us or arrived via history).
 */
function requestCloseDetail(): void {
  if (state.will !== null) history.back();
  else closeDetail();
}

function handlePopState(): void {
  const next = parseUrlState(location.search);
  const catalogueChanged = !catalogueEquals(next, state);
  const willChanged = next.will !== state.will;
  state = next;
  cursorStack = cursorStackFromHistory();
  if (catalogueChanged) {
    syncControls();
    void runSearch();
  }
  if (willChanged) {
    if (state.will) void openDetail(state.will, { push: false });
    else {
      detailSeq += 1; // cancel any pending open
      closeDetail();
    }
  }
}

function handleDelegatedClick(event: Event): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const opener = target.closest("[data-open-detail]") as HTMLElement | null;
  if (opener) {
    void openDetail(opener.dataset.openDetail ?? "", { push: true });
    return;
  }
  if (target.closest("[data-detail-close]")) {
    requestCloseDetail();
    return;
  }
  const copier = target.closest("[data-copy]") as HTMLElement | null;
  if (copier) {
    void copyFrom(copier);
    return;
  }
  if (target.closest("[data-retry]")) {
    void runSearch();
    return;
  }
  if (target.closest("[data-retry-detail]") && state.will) {
    void openDetail(state.will, { push: false });
    return;
  }
  if (target.closest("[data-clear-all]")) {
    clearAll();
  }
}

/* ---------------------------------- events -------------------------------- */

function bindEvents(): void {
  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    applyQuery(els.input.value, { scroll: true });
  });

  els.input.addEventListener("input", () => {
    syncQueryAffordances(els.input.value);
    cancelDebounce();
    debounceTimer = window.setTimeout(() => {
      debounceTimer = undefined;
      applyQuery(els.input.value, {});
    }, DEBOUNCE_MS);
  });

  els.clearQuery.addEventListener("click", () => {
    cancelDebounce();
    els.input.value = "";
    applyQuery("", {});
    els.input.focus();
  });

  document.querySelectorAll<HTMLButtonElement>(".w-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      cancelDebounce();
      const value = chip.dataset.chip ?? "";
      els.input.value = value;
      applyQuery(value, { scroll: true });
    });
  });

  els.parish.addEventListener("change", () =>
    setFilter("parish", els.parish.value),
  );
  els.archive.addEventListener("change", () =>
    setFilter("archive", els.archive.value),
  );
  els.century.addEventListener("change", () =>
    setFilter("century", els.century.value),
  );
  els.sort.addEventListener("change", () => setSort(els.sort.value));

  els.layoutList.addEventListener("click", () => setLayout("list"));
  els.layoutGrid.addEventListener("click", () => setLayout("grid"));

  els.clearFilters.addEventListener("click", clearAll);

  els.prev.addEventListener("click", () => {
    if (cursorStack.length === 0) return;
    cursorStack.pop();
    state.cursor = cursorStack[cursorStack.length - 1] ?? "";
    replaceStateUrl();
    void runSearch();
  });

  els.next.addEventListener("click", () => {
    if (nextCursor === null) return;
    cursorStack.push(nextCursor);
    state.cursor = nextCursor;
    replaceStateUrl();
    void runSearch();
  });

  document.addEventListener("click", handleDelegatedClick);

  els.detail.addEventListener("cancel", (event) => {
    event.preventDefault(); // route Escape through history for URL sync
    requestCloseDetail();
  });
  els.detail.addEventListener("click", (event) => {
    if (event.target === els.detail) requestCloseDetail(); // backdrop click
  });

  window.addEventListener("popstate", handlePopState);
}

/* ----------------------------------- init --------------------------------- */

export function initWillsPage(): void {
  if (initialised) return;
  initialised = true;

  els = collectElements();
  state = parseUrlState(location.search);
  cursorStack = cursorStackFromHistory();

  const canonical = serializeUrlState(state);
  if (location.search !== canonical) {
    // Malformed/decorated deep links are normalized in the address bar.
    history.replaceState(
      { cursors: [...cursorStack] },
      "",
      `${location.pathname}${canonical}`,
    );
  }

  applyFacetsToControls();
  syncControls();
  bindEvents();
  initWillViewer(document);
  void loadFacets();

  void (async () => {
    await runSearch();
    const pendingWill = state.will;
    if (!pendingWill) return;
    // Deep link: rewrite the landing entry to the catalogue state, then push a
    // detail entry so browser Back closes the detail instead of leaving.
    const detailUrl = `${location.pathname}${serializeUrlState(state)}`;
    const catalogueUrl = `${location.pathname}${serializeUrlState({ ...state, will: null, action: null })}`;
    const historyState = { cursors: [...cursorStack] };
    history.replaceState(historyState, "", catalogueUrl);
    history.pushState(historyState, "", detailUrl);
    await openDetail(pendingWill, { push: false });
  })();
}
