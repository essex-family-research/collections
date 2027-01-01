import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";

/**
 * Maps catalogue + viewer (task 3.8). Product data is mocked at the public
 * DTO boundary only — sample maps live in this test, never in the product.
 */
const svg = (label: string, w = 800, h = 600) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#e9e2d2"/><text x="40" y="80" font-size="42" font-family="sans-serif">${label}</text></svg>`;

const maps = [
  { id: "11111111-1111-4111-8111-111111111111", kind: "MAP", title: "A Chart of the Blackwater Estuary and the Town of Maldon with a deliberately long title to wrap",
    date: "1793–1794", place: "Maldon, Essex", archive: "Essex Record Office", reference: "D/DU 1",
    collection: "County Maps", rights: "Public domain", status: "PUBLISHED", preview: "BLURRED",
    fileName: "maldon-1794.jpg", downloadRights: "MEMBERS_DOWNLOAD" },
  { id: "22222222-2222-4222-8222-222222222222", kind: "MAP", title: "Plan of Chelmsford",
    date: "1842", place: "Chelmsford, Essex", archive: "Essex Record Office", reference: "D/DU 2",
    collection: "County Maps", rights: "To be confirmed", status: "PUBLISHED", preview: "PLACEHOLDER",
    fileName: "chelmsford-1842.jpg", downloadRights: "VIEW_ONLY" },
  { id: "33333333-3333-4333-8333-333333333333", kind: "MAP", title: "Brentwood and Neighbouring Villages",
    date: "1754", place: "Brentwood, Essex", archive: "David Rumsey Map Collection", reference: "Page 20",
    collection: "Rumsey", rights: "Public domain", status: "PUBLISHED", preview: "BLURRED",
    fileName: "brentwood-1754.jpg", downloadRights: "MEMBERS_DOWNLOAD" },
  { id: "44444444-4444-4444-8444-444444444444", kind: "MAP", title: "Colchester",
    date: "1760", place: "Colchester, Essex", archive: "To be confirmed", reference: null,
    collection: null, rights: null, status: "PUBLISHED", preview: "PLACEHOLDER",
    fileName: "colchester-1760.jpg", downloadRights: "MEMBERS_DOWNLOAD" },
  { id: "55555555-5555-4555-8555-555555555555", kind: "MAP", title: "Essex Divided into its Hundreds",
    date: "1764", place: "Essex", archive: "To be confirmed", reference: null,
    collection: null, rights: null, status: "PUBLISHED", preview: "PLACEHOLDER",
    fileName: "essex-hundreds-1764.jpg", downloadRights: "MEMBERS_DOWNLOAD" },
  { id: "66666666-6666-4666-8666-666666666666", kind: "MAP", title: "Southend",
    date: "1901", place: "Southend, Essex", archive: "Essex Record Office", reference: "D/DU 6",
    collection: "County Maps", rights: "To be confirmed", status: "PUBLISHED", preview: "PLACEHOLDER",
    fileName: "southend-1901.jpg", downloadRights: "MEMBERS_DOWNLOAD" },
];

async function mockMaps(page: Page, member = false) {
  await page.route("**/collections/api/public/maps**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/blurred-preview"))
      return route.fulfill({ status: 200, contentType: "image/svg+xml", body: svg("blurred preview", 320, 240) });
    return route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ items: maps, nextCursor: null }) });
  });
  await page.route("**/collections/api/maps/*/image", (route) =>
    route.fulfill({ status: 200, contentType: "image/svg+xml", body: svg("original map") }));
  await page.route("**/collections/api/maps/*/download", (route) =>
    route.fulfill({ status: 200, contentType: "image/svg+xml",
      headers: { "Content-Disposition": 'attachment; filename="map.jpg"' }, body: svg("download") }));
  await page.route("**/sign-in*", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<h1>Sign in</h1>" }));
  if (member) {
    await page.route("**/maps/", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== "/maps/") return route.continue();
      const response = await route.fetch();
      const html = (await response.text()).replace('data-member="false"', 'data-member="true"');
      return route.fulfill({ response, body: html });
    });
  }
}
async function overflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}
async function cardBoxes(page: Page) {
  return page.locator(".m-card").evaluateAll((cards) =>
    cards.map((c) => { const r = c.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }));
}

test("@maps guest catalogue: blurred vs placeholder, equal cards, filters, empty, sign-in return", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockMaps(page);
  await page.goto("/maps/");
  await expect(page.locator(".m-card")).toHaveCount(6);
  await expect(page.locator("#maps-count")).toContainText("6 maps");
  // Rights-evidenced blurred preview vs rights-unknown placeholder.
  await expect(page.locator(`#maps-grid img[src*="blurred-preview"]`)).toHaveCount(2);
  await expect.poll(async () => page.locator(`#maps-grid img[src*="blurred-preview"]`).first()
    .evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator("#maps-grid .m-placeholder")).toHaveCount(4);
  await expect(page.locator("#maps-grid .m-placeholder").first()).toContainText("Sign in to view this map");
  const boxes = await cardBoxes(page);
  console.log("MAPS_CARD_BOXES_DESKTOP", JSON.stringify(boxes));
  const rows = new Map<number, typeof boxes>();
  for (const b of boxes) rows.set(b.y, [...(rows.get(b.y) ?? []), b]);
  for (const row of rows.values()) {
    expect(new Set(row.map((b) => b.w)).size).toBe(1);
    expect(new Set(row.map((b) => b.h)).size).toBe(1);
  }
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  mkdirSync("test-results/maps-screenshots", { recursive: true });
  await page.screenshot({ path: "test-results/maps-screenshots/maps-desktop.png" });

  // Search + filters + sort.
  await page.getByRole("searchbox", { name: "Search maps" }).fill("Maldon");
  await expect(page.locator(".m-card")).toHaveCount(1);
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page.locator(".m-card")).toHaveCount(6);
  await page.locator("#filter-archive").selectOption("Essex Record Office");
  await expect(page.locator(".m-card")).toHaveCount(3);
  await page.locator("#filter-archive").selectOption("All archives");
  await page.locator("#filter-century").selectOption("18th century");
  await expect(page.locator(".m-card")).toHaveCount(4);
  await page.locator("#filter-century").selectOption("All centuries");
  await page.locator("#filter-sort").selectOption("Oldest first");
  await expect(page.locator(".m-card h2").first()).toContainText("Brentwood");
  await page.locator("#filter-sort").selectOption("Title A–Z");

  // List view + empty state.
  await page.getByRole("button", { name: "List view" }).click();
  await expect(page.locator(".m-row")).toHaveCount(6);
  await page.getByRole("button", { name: "Grid view" }).click();
  await page.getByRole("searchbox", { name: "Search maps" }).fill("nothing-matches-this");
  await expect(page.locator("#maps-empty")).toContainText("No maps match that search.");
  await page.getByRole("button", { name: /Clear search & filters/ }).click();
  await expect(page.locator(".m-card")).toHaveCount(6);

  // Guest View invites sign-in and returns to the exact record.
  await page.locator(".m-card").first().getByRole("button", { name: "View ›" }).click();
  await page.waitForURL(/\/sign-in\?returnTo=/);
  const returnTo = new URL(page.url()).searchParams.get("returnTo");
  expect(returnTo).toContain(`map=${maps[0].id}`);
  expect(returnTo).toContain("action=view");
});

test("@maps guest Download and blurred-image click invite sign-in", async ({ page }) => {
  await mockMaps(page);
  await page.goto("/maps/");
  await expect(page.locator(".m-card")).toHaveCount(6);
  // VIEW_ONLY card (Chelmsford) has Download disabled.
  await expect(page.locator(".m-card", { hasText: "Plan of Chelmsford" })
    .getByRole("button", { name: "Download ›" })).toBeDisabled();
  await page.locator(".m-card").first().getByRole("button", { name: "Download ›" }).click();
  await page.waitForURL(/\/sign-in\?returnTo=/);
  expect(new URL(page.url()).searchParams.get("returnTo")).toContain("action=download");
  await page.goto("/maps/");
  await expect(page.locator(".m-card")).toHaveCount(6);
  await page.locator(".m-thumb").first().click();
  await page.waitForURL(/\/sign-in\?returnTo=/);
  expect(new URL(page.url()).searchParams.get("returnTo")).toContain(`map=${maps[0].id}`);
});

test("@maps member viewer: every control, preset, slider, keyboard, reset on change", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockMaps(page, true);
  await page.goto("/maps/");
  await expect(page.locator(".m-card")).toHaveCount(6);
  await page.locator(".m-card").first().getByRole("button", { name: "View ›" }).click();
  const viewer = page.locator("#viewer");
  await expect(viewer).toBeVisible();
  await expect(page.locator("#viewer-title")).toContainText("Blackwater");
  const img = page.locator("#viewer-img");
  await expect(img).toHaveAttribute("src", /\/collections\/api\/maps\/.+\/image/);

  // Zoom buttons + percentage reset.
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.locator("#zoom-label")).toHaveText("125%");
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(page.locator("#zoom-label")).toHaveText("100%");
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Reset zoom" }).click();
  await expect(page.locator("#zoom-label")).toHaveText("100%");
  // Double-click zoom + wheel zoom.
  await page.locator("#viewer-stage-wrap").dblclick({ position: { x: 300, y: 300 } });
  await expect(page.locator("#zoom-label")).toHaveText("200%");
  await page.locator("#viewer-stage-wrap").dblclick({ position: { x: 300, y: 300 } });
  await expect(page.locator("#zoom-label")).toHaveText("100%");
  await page.mouse.move(720, 500);
  await page.mouse.wheel(0, -600);
  await expect(page.locator("#zoom-label")).not.toHaveText("100%");
  // Drag pan changes transform.
  const before = await img.evaluate((el) => (el as HTMLElement).style.transform);
  await page.mouse.move(720, 500);
  await page.mouse.down();
  await page.mouse.move(820, 560, { steps: 8 });
  await page.mouse.up();
  const after = await img.evaluate((el) => (el as HTMLElement).style.transform);
  expect(after).not.toBe(before);
  expect(after).toContain("translate(100px, 60px)");
  // Fit resets zoom/rotation/pan.
  await page.getByRole("button", { name: "Fit to screen" }).click();
  await expect(page.locator("#zoom-label")).toHaveText("100%");
  await expect(img).toHaveCSS("transform", /matrix\(1, 0, 0, 1, 0, 0\)/);

  // Rotate buttons + degrees reset.
  await page.getByRole("button", { name: "Rotate right 90°" }).click();
  await expect(page.locator("#rotation-label")).toHaveText("90°");
  await page.getByRole("button", { name: "Rotate left 90°" }).click();
  await expect(page.locator("#rotation-label")).toHaveText("0°");
  await page.getByRole("button", { name: "Rotate right 90°" }).click();
  await page.getByRole("button", { name: "Reset rotation" }).click();
  await expect(page.locator("#rotation-label")).toHaveText("0°");

  // Colour & brightness: presets + every slider + reset.
  await page.getByRole("button", { name: "Colour & brightness" }).click();
  await expect(page.locator("#viewer-adjust")).toBeVisible();
  for (const preset of ["Sepia", "B&W", "Vivid", "Original"]) {
    await page.getByRole("button", { name: preset, exact: true }).click();
    await expect(page.getByRole("button", { name: preset, exact: true }))
      .toHaveAttribute("aria-pressed", "true");
  }
  const setSlider = async (label: string, value: string) => {
    await page.getByLabel(label, { exact: true }).fill(value);
    await page.getByLabel(label, { exact: true }).dispatchEvent("input");
  };
  await setSlider("Rotate", "45");
  await expect(page.locator("#rotation-label")).toHaveText("45°");
  await setSlider("Brightness", "130");
  await expect(page.locator("#slider-brightness-value")).toHaveText("130%");
  await setSlider("Contrast", "80");
  await expect(page.locator("#slider-contrast-value")).toHaveText("80%");
  await setSlider("Saturation", "160");
  await expect(page.locator("#slider-saturation-value")).toHaveText("160%");
  await setSlider("Colour", "90");
  await expect(page.locator("#slider-colour-value")).toHaveText("90°");
  const filter = await img.evaluate((el) => (el as HTMLElement).style.filter);
  expect(filter).toContain("brightness(130%)");
  expect(filter).toContain("hue-rotate(90deg)");
  await page.getByRole("button", { name: "Reset adjustments" }).click();
  await expect(page.locator("#rotation-label")).toHaveText("0°");
  await expect(page.locator("#slider-brightness-value")).toHaveText("100%");
  mkdirSync("test-results/maps-screenshots", { recursive: true });
  await page.screenshot({ path: "test-results/maps-screenshots/maps-viewer-desktop.png" });
  await page.getByRole("button", { name: "Colour & brightness" }).click();

  // Floating details card.
  await page.getByRole("button", { name: "Map details" }).click();
  const details = page.locator("#viewer-details");
  await expect(details).toBeVisible();
  for (const text of ["Title", "Blackwater", "1793–1794", "Maldon, Essex", "Essex Record Office", "D/DU 1",
    "County Maps", "Public domain", "maldon-1794.jpg"])
    await expect(details).toContainText(text);

  // Prev/next wrap + state reset on map change + arrow keys.
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.locator("#zoom-label")).toHaveText("125%");
  await page.getByRole("button", { name: "Next map" }).click();
  await expect(page.locator("#viewer-title")).toContainText("Brentwood");
  await expect(page.locator("#zoom-label")).toHaveText("100%");
  await expect(details).toBeHidden();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#viewer-title")).toContainText("Colchester");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#viewer-title")).toContainText("Brentwood");
  await page.getByRole("button", { name: "Previous map" }).click();
  await expect(page.locator("#viewer-title")).toContainText("Blackwater");
  await page.getByRole("button", { name: "Previous map" }).click();
  await expect(page.locator("#viewer-title")).toContainText("Southend");

  // Download from viewer.
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download image" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBeTruthy();

  // Focus trap: Tab from the last viewer control cycles inside the viewer.
  await page.getByRole("button", { name: "Close", exact: true }).focus();
  for (let i = 0; i < 30; i++) await page.keyboard.press("Tab");
  const focusInViewer = await page.evaluate(() =>
    document.querySelector("#viewer")?.contains(document.activeElement));
  expect(focusInViewer).toBe(true);

  // Escape closes; Close button closes.
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await page.locator(".m-card").first().getByRole("button", { name: "View ›" }).click();
  await expect(viewer).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(viewer).toBeHidden();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});

test("@maps tablet and mobile screenshots, equal cards, no overflow", async ({ page }) => {
  await mockMaps(page);
  mkdirSync("test-results/maps-screenshots", { recursive: true });
  for (const [name, width, height] of [["tablet", 768, 1024], ["mobile", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/maps/");
    await expect(page.locator(".m-card")).toHaveCount(6);
    const boxes = await cardBoxes(page);
    console.log(`MAPS_CARD_BOXES_${name.toUpperCase()}`, JSON.stringify(boxes));
    const rows = new Map<number, typeof boxes>();
    for (const b of boxes) rows.set(b.y, [...(rows.get(b.y) ?? []), b]);
    for (const row of rows.values()) {
      expect(new Set(row.map((b) => b.w)).size).toBe(1);
      expect(new Set(row.map((b) => b.h)).size).toBe(1);
    }
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `test-results/maps-screenshots/maps-${name}.png` });
  }
});

test("@maps honest empty state when catalogue unavailable", async ({ page }) => {
  await page.route("**/collections/api/public/maps*", (route) =>
    route.fulfill({ status: 503, contentType: "application/json",
      body: JSON.stringify({ error: { code: "dependency_unavailable", message: "down" }, requestId: "t" }) }));
  await page.goto("/maps/");
  await expect(page.locator("#maps-status")).toContainText("temporarily unavailable");
  await expect(page.locator(".m-card")).toHaveCount(0);
});

test("@maps member thumbnail 403 falls back to placeholder", async ({ page }) => {
  await mockMaps(page, true);
  // Registered after mockMaps so this denial wins for member thumbnails.
  await page.route("**/collections/api/maps/*/image", (route) =>
    route.fulfill({ status: 403, contentType: "application/json",
      body: JSON.stringify({ error: { code: "forbidden", message: "no" }, requestId: "t" }) }));
  await page.goto("/maps/");
  await expect(page.locator(".m-card")).toHaveCount(6);
  await expect(page.locator("#maps-grid .m-placeholder").first()).toBeVisible();
});

/**
 * Non-mocked denial checks against the real preview server (no page.route):
 * no catalogue database URL is configured in preview (flag on since
 * 2026-12-30, DB secrets absent), so guest blurred preview must 404
 * with no image bytes and guest originals must 401. PRIVATE / VIEW_ONLY
 * member denial needs a seeded DB + member ticket, which preview does not
 * have; those are covered at service level in tests/unit/admin-service.test.mjs
 * ("member PRIVATE and VIEW_ONLY download denied 403") with injected deps.
 */
test("@maps non-mocked guest denials: blurred 404, originals 401, SSR no-store", async ({ request }) => {
  const id = "99999999-9999-4999-8999-999999999999";
  const blurred = await request.get(`/collections/api/public/maps/${id}/blurred-preview`);
  expect(blurred.status()).toBe(404);
  expect(blurred.headers()["content-type"] ?? "").not.toContain("image/");
  for (const path of [`/collections/api/maps/${id}/image`, `/collections/api/maps/${id}/download`]) {
    const res = await request.get(path);
    expect(res.status()).toBe(401);
    expect(res.headers()["content-type"] ?? "").not.toContain("image/");
  }
  // Canonical page contract: exact /maps 308s to /maps/ with the query kept.
  const redirect = await request.get("/maps?q=1", { maxRedirects: 0 });
  expect(redirect.status()).toBe(308);
  expect(redirect.headers().location).toBe("/maps/?q=1");
  const page = await request.get("/maps/");
  expect(page.status()).toBe(200);
  expect(page.headers()["cache-control"] ?? "").toContain("no-store");
  expect(page.headers()["content-security-policy"] ?? "").toContain("script-src 'self'");
  const list = await request.get("/collections/api/public/maps");
  if (list.status() === 200) {
    const body = await list.json();
    for (const item of body.items ?? []) expect(item.downloadRights).not.toBe("PRIVATE");
  } else {
    expect(list.status()).toBe(503);
  }
});
