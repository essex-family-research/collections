import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";

/**
 * Same-domain namespace proof (openspec change
 * same-domain-collections-namespace).
 *
 * Simulates www routing per docs/same-domain-routing.md: only `/maps`,
 * `/maps/`, `/wills`, `/wills/` and `/collections/*` may reach the local
 * server (the six dashboard routes). Everything static-page still owns —
 * `/_astro/*`, `/api/*`, `/favicon*` — is fulfilled 404 and recorded as a
 * violation; the tests assert ZERO violations, so a browser reference to a
 * legacy path fails here even though the local server would happily serve
 * it. Catalogue data is mocked at the `/collections/api/*` boundary only.
 */

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/wills/contracts/${name}.json`, import.meta.url), "utf8"),
  );
const search = fixture("search-default").response.body;
const facets = fixture("facets").response.body;

const svg = (label: string, w = 800, h = 600) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#e9e2d2"/><text x="40" y="80" font-size="42" font-family="sans-serif">${label}</text></svg>`;

const maps = [
  { id: "11111111-1111-4111-8111-111111111111", kind: "MAP", title: "A Chart of the Blackwater Estuary",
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
];

const VIEWPORTS = [
  ["desktop", 1440, 900],
  ["tablet", 834, 1112],
  ["mobile", 390, 844],
] as const;

interface Harness {
  violations: string[];
  consoleCsp: string[];
}

async function simulateWww(page: Page, harness: Harness): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      const list = (window as unknown as { __cspViolations: string[] }).__cspViolations;
      list.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text()))
      harness.consoleCsp.push(message.text());
  });
  // Registered FIRST: later-registered routes win, so the catalogue mocks
  // below override this catch-all for /collections/api/* while every other
  // request is either explicitly allowed or recorded as a violation.
  await page.route("**/*", (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const allowed =
      pathname === "/maps" ||
      pathname === "/maps/" ||
      pathname === "/wills" ||
      pathname === "/wills/" ||
      pathname.startsWith("/collections/");
    if (allowed) return route.continue();
    harness.violations.push(pathname);
    return route.fulfill({
      status: 404,
      contentType: "text/plain",
      body: "namespace violation: www would serve static-page here",
    });
  });
}

async function mockCatalogue(page: Page): Promise<void> {
  await page.route("**/collections/api/public/maps**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/blurred-preview"))
      return route.fulfill({ status: 200, contentType: "image/svg+xml", body: svg("blurred preview", 320, 240) });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: maps, nextCursor: null }),
    });
  });
  await page.route("**/collections/api/wills/facets", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(facets) }),
  );
  await page.route("**/collections/api/wills/search?*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(search) }),
  );
}

async function assertStyledNoOverflow(page: Page, headerSelector: string): Promise<void> {
  const header = page.locator(headerSelector);
  await expect(header).toBeVisible();
  const background = await header.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(background).not.toBe("transparent");
  expect(background).not.toBe("rgba(0, 0, 0, 0)");
  const fontFamily = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  expect(fontFamily).toContain("-apple-system");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("@samespace @samedomain maps: namespace-clean, styled at desktop/tablet/mobile", async ({ page }) => {
  const harness: Harness = { violations: [], consoleCsp: [] };
  await simulateWww(page, harness);
  await mockCatalogue(page);
  mkdirSync("test-results/same-domain-screenshots", { recursive: true });
  for (const [name, width, height] of VIEWPORTS) {
    await page.setViewportSize({ width, height });
    await page.goto("/maps/");
    await expect(page.locator(".m-card")).toHaveCount(maps.length);
    await expect(page.locator("#ef-top .brand")).toBeVisible();
    await assertStyledNoOverflow(page, "#ef-top .bar");
    await page.screenshot({
      path: `test-results/same-domain-screenshots/maps-${name}.png`,
      fullPage: true,
    });
  }
  expect(harness.violations).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations)).toEqual([]);
  expect(harness.consoleCsp).toEqual([]);
});

test("@samespace @samedomain wills: namespace-clean, styled at desktop/tablet/mobile", async ({ page }) => {
  const harness: Harness = { violations: [], consoleCsp: [] };
  await simulateWww(page, harness);
  await mockCatalogue(page);
  mkdirSync("test-results/same-domain-screenshots", { recursive: true });
  for (const [name, width, height] of VIEWPORTS) {
    await page.setViewportSize({ width, height });
    await page.goto("/wills/");
    await expect(page.locator(".w-card")).toHaveCount(search.items.length);
    await expect(page.locator("#ef-top .brand")).toBeVisible();
    await assertStyledNoOverflow(page, "#ef-top .bar");
    await page.screenshot({
      path: `test-results/same-domain-screenshots/wills-${name}.png`,
      fullPage: true,
    });
  }
  expect(harness.violations).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations)).toEqual([]);
  expect(harness.consoleCsp).toEqual([]);
});

test("@samespace @samedomain namespace API and canonical redirect contract", async ({ request }) => {
  // Real server, no page.route: guest search is live (never 404, never data).
  const searchResponse = await request.get("/collections/api/wills/search", {
    headers: { accept: "application/json" },
  });
  expect([401, 503]).toContain(searchResponse.status());

  // Blocklist: admin/docs/health do not exist under the namespace.
  for (const path of [
    "/collections/api/admin/wills",
    "/collections/api/docs",
    "/collections/api/health",
  ]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
  }

  // Canonical pages: exact slashless forms 308 with the query preserved.
  const maps = await request.get("/maps?q=1", { maxRedirects: 0 });
  expect(maps.status()).toBe(308);
  expect(maps.headers().location).toBe("/maps/?q=1");
  const wills = await request.get("/wills?q=martha", { maxRedirects: 0 });
  expect(wills.status()).toBe(308);
  expect(wills.headers().location).toBe("/wills/?q=martha");

  // Canonical forms serve HTML with the strict same-origin CSP.
  for (const path of ["/maps/", "/wills/"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    const csp = response.headers()["content-security-policy"] ?? "";
    expect(csp, path).toContain("script-src 'self'");
    expect(csp, path).not.toContain("unsafe-eval");
    expect(csp, path).not.toContain("*");
    expect(response.headers()["access-control-allow-origin"]).toBeUndefined();
  }
});
