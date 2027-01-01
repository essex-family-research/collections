import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/wills/contracts/${name}.json`, import.meta.url), "utf8"),
  );

const search = fixture("search-default").response.body;
const facets = fixture("facets").response.body;
const firstId: string = search.items[0].id;

/** Keep the browser tests independent of a database and platform auth. */
async function mockCatalogue(page: Page) {
  await page.route("**/collections/api/wills/facets", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(facets) }),
  );
  await page.route("**/collections/api/wills/search?*", (route) => {
    const url = new URL(route.request().url());
    const q = url.searchParams.get("q")?.toLowerCase() ?? "";
    const body = q === "nothing-matches"
      ? { items: [], nextCursor: null, total: 0 }
      : url.searchParams.has("cursor")
        ? { items: [search.items[1]], nextCursor: null, total: search.total }
        : q
          ? { items: search.items.filter((item: { surname: string; firstName: string }) =>
              `${item.surname} ${item.firstName}`.toLowerCase().includes(q),
            ), nextCursor: null, total: 1 }
          : search;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
}

test("@wills public catalogue renders cards, facets, pagination and screenshots", async ({ page }, testInfo) => {
  // Canonical page contract: exact /wills 308s to /wills/ with the query kept.
  const redirect = await page.request.get("/wills?q=x", { maxRedirects: 0 });
  expect(redirect.status()).toBe(308);
  expect(redirect.headers().location).toBe("/wills/?q=x");
  await mockCatalogue(page);
  const response = await page.goto("/wills/");
  expect(response?.status()).toBe(200);
  await expect(page.locator(".w-card")).toHaveCount(2);
  await expect(page.locator("#wills-count")).toContainText("137 wills found");
  await expect(page.locator("#wills-parish option")).toHaveCount(3);
  await expect(page.locator("#wills-next")).toBeEnabled();
  await expect(page.locator("body")).not.toContainText("private/r2/");
  await page.screenshot({ path: testInfo.outputPath("wills-desktop.png"), fullPage: true });

  await page.getByRole("button", { name: "List view" }).click();
  await expect(page.locator(".w-row")).toHaveCount(2);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.locator("#wills-page-info")).toHaveText("Page 2");
  await expect(page.locator(".w-row")).toHaveCount(1);
  await page.getByRole("button", { name: "Previous" }).click();
  await expect(page.locator("#wills-page-info")).toHaveText("Page 1");
});

test("@wills search, filter, copy and layout remain keyboard accessible", async ({ page }) => {
  await mockCatalogue(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => { (window as any).__copiedReference = text; } },
    });
  });
  await page.goto("/wills/");
  await expect(page.locator(".w-card")).toHaveCount(2);

  await page.getByRole("searchbox", { name: "Search wills" }).fill("Fairweather");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.locator(".w-card")).toHaveCount(1);
  await expect(page).toHaveURL(/q=Fairweather/);
  await expect(page.locator("#wills-sort")).toHaveValue("relevance");
  await expect(page.locator("#wills-status")).toContainText("1 will found");

  await page.locator("#wills-parish").selectOption("St Margaret's");
  await expect(page).toHaveURL(/parish=St\+Margaret%27s/);
  await page.getByRole("button", { name: /Copy reference EX\/DP\/1603\/142/ }).first().click();
  await expect(page.locator("#wills-status")).toContainText("Reference copied");
  expect(await page.evaluate(() => (window as any).__copiedReference)).toBe("EX/DP/1603/142");
});

test("@wills detail deep link and Back preserve catalogue state", async ({ page }) => {
  await mockCatalogue(page);
  await page.goto(`/wills/?q=Fairweather&will=${firstId}`);
  await expect(page.locator("#wills-detail")).toBeVisible();
  await expect(page.locator("#wills-detail")).toContainText("Fairweather, Martha");
  await page.keyboard.press("Escape");
  await expect(page.locator("#wills-detail")).not.toBeVisible();
  await expect(page).toHaveURL(/q=Fairweather/);
  expect(new URL(page.url()).searchParams.has("will")).toBe(false);

  await page.getByRole("button", { name: "Fairweather, Martha" }).click();
  await expect(page.locator("#wills-detail")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#wills-detail")).not.toBeVisible();
});

test("@wills deep link resolves a published Will beyond the first browse page by ID", async ({ page }) => {
  const target = search.items[1];
  let idLookups = 0;
  await page.route("**/collections/api/wills/facets", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(facets) }),
  );
  await page.route("**/collections/api/wills/search?*", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("id") === target.id) {
      idLookups += 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [target], nextCursor: null, total: 1 }),
      });
    }
    // The target is absent from both the first browse page and a larger
    // ordinary search page. ID lookup must be the path that resolves it.
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [search.items[0]], nextCursor: null, total: 137 }),
    });
  });

  await page.goto(`/wills/?will=${target.id}`);
  await expect(page.locator("#wills-detail")).toBeVisible();
  await expect(page.locator("#wills-detail")).toContainText("Dorrington, Hester");
  expect(idLookups).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("#wills-detail")).not.toBeVisible();
  expect(new URL(page.url()).searchParams.has("will")).toBe(false);
});

test("@wills malformed URL normalizes and empty search can be cleared", async ({ page }) => {
  await mockCatalogue(page);
  await page.goto("/wills/?sort=bogus&century=999&will=%3Cscript%3E&q=nothing-matches");
  await expect(page.locator(".w-state-title")).toHaveText("No wills match that search.");
  expect(new URL(page.url()).searchParams.has("sort")).toBe(false);
  expect(new URL(page.url()).searchParams.has("century")).toBe(false);
  expect(new URL(page.url()).searchParams.has("will")).toBe(false);
  await page.getByRole("button", { name: "Show all wills" }).click();
  await expect(page.locator(".w-card")).toHaveCount(2);
});

test("@wills 429 and 503 show retryable errors without clearing the query", async ({ page }) => {
  await page.route("**/collections/api/wills/facets", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(facets) }),
  );
  let calls = 0;
  await page.route("**/collections/api/wills/search?*", (route) => {
    calls += 1;
    if (calls === 1) return route.fulfill({ status: 429, contentType: "application/json", headers: { "Retry-After": "2" }, body: JSON.stringify({ error: { code: "rate_limited", message: "Too many requests." } }) });
    if (calls === 2) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "service_unavailable", message: "Search is temporarily unavailable." } }) });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(search) });
  });
  await page.goto("/wills/?q=Fairweather");
  await expect(page.locator(".w-state-title")).toContainText("Too many searches");
  await expect(page.getByRole("searchbox", { name: "Search wills" })).toHaveValue("Fairweather");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".w-state-title")).toContainText("temporarily unavailable");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".w-card")).toHaveCount(2);
});

test("@wills mobile layout stays within viewport", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockCatalogue(page);
  await page.goto("/wills/");
  await expect(page.locator(".w-card")).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("wills-mobile.png"), fullPage: true });
});
