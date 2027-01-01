import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const searchFixture = JSON.parse(
  readFileSync(new URL("../fixtures/wills/contracts/search-default.json", import.meta.url), "utf8"),
);
const facetsFixture = JSON.parse(
  readFileSync(new URL("../fixtures/wills/contracts/facets.json", import.meta.url), "utf8"),
);
const willId: string = searchFixture.response.body.items[0].id;

async function mockCatalogue(page: Page): Promise<void> {
  await page.route("**/collections/api/wills/search?**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(searchFixture.response.body) }),
  );
  await page.route("**/collections/api/wills/facets", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(facetsFixture.response.body) }),
  );
}

async function openWill(page: Page): Promise<void> {
  await page.goto("/wills/?q=martha");
  await page.getByRole("button", { name: "Fairweather, Martha" }).first().click();
  await expect(page.locator("#wills-detail")).toBeVisible();
}

function smallPdf(): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length 47 >>\nstream\nBT /F1 18 Tf 40 200 Td (Test document) Tj ET\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const startXref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test.beforeEach(async ({ page }) => {
  await mockCatalogue(page);
});

test("@wills-viewer anonymous View keeps catalogue state in same-origin sign-in return", async ({ page }) => {
  const pdfRequests: string[] = [];
  await page.route(`**/collections/api/wills/${willId}/pdf?**`, (route) => {
    pdfRequests.push(route.request().method());
    return route.fulfill({ status: 401, contentType: "application/json", body: '{"error":{"code":"unauthorized"}}' });
  });
  await openWill(page);
  await page.locator("#wills-detail").getByRole("button", { name: "View PDF" }).click();
  await expect(page).toHaveURL(/\/sign-in\?returnTo=/);
  const destination = new URL(page.url());
  const returnTo = destination.searchParams.get("returnTo");
  expect(returnTo).toBe(`/wills?q=martha&will=${willId}&action=view`);
  expect(pdfRequests).toEqual(["HEAD"]);
});

for (const [status, message] of [
  [403, "Your account does not have access to this document."],
  [404, "This document is not available."],
  [503, "The document service is temporarily unavailable. Please try again."],
] as const) {
  test(`@wills-viewer ${status} shows distinct safe feedback`, async ({ page }) => {
    await page.route(`**/collections/api/wills/${willId}/pdf?**`, (route) =>
      route.fulfill({ status, contentType: "application/json", body: '{"error":{"message":"private bucket key"}}' }),
    );
    await openWill(page);
    await page.locator("#wills-detail").getByRole("button", { name: "View PDF" }).click();
    const viewer = page.locator('[data-wills-viewer-dialog]');
    await expect(viewer).toBeVisible();
    await expect(viewer.getByRole("status").first()).toHaveText(message);
    await expect(viewer).not.toContainText("private bucket key");
    if (status === 503) await expect(viewer.getByRole("button", { name: "Try again" })).toBeVisible();
    else await expect(viewer.getByRole("button", { name: "Try again" })).toHaveCount(0);
  });
}

test("@wills-viewer renders same-origin PDF lazily, traps focus and restores it on Escape", async ({ page }) => {
  const pdf = smallPdf();
  const pdfRequests: string[] = [];
  const loadedScripts: string[] = [];
  page.on("request", (request) => {
    if (/pdf(?:\.worker)?(?:\.[\w-]+)?\.mjs/.test(request.url())) loadedScripts.push(request.url());
  });
  await page.route(`**/collections/api/wills/${willId}/pdf?**`, (route) => {
    pdfRequests.push(`${route.request().method()} ${route.request().url()}`);
    return route.fulfill({
      status: 200,
      contentType: "application/pdf",
      headers: { "Accept-Ranges": "bytes", "Cache-Control": "private, no-store", "Content-Length": String(pdf.length) },
      body: route.request().method() === "HEAD" ? undefined : pdf,
    });
  });
  await openWill(page);
  expect(loadedScripts).toEqual([]);
  const opener = page.locator("#wills-detail").getByRole("button", { name: "View PDF" });
  await opener.click();
  const viewer = page.locator('[data-wills-viewer-dialog]');
  await expect(viewer.getByRole("status").first()).toHaveText("Displaying the original document.");
  await expect(viewer.locator("canvas")).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Download this document" })).toBeVisible();
  expect(pdfRequests.some((request) => request.startsWith("HEAD "))).toBe(true);
  expect(pdfRequests.some((request) => request.startsWith("GET "))).toBe(true);
  expect(pdfRequests.every((request) => new URL(request.split(" ")[1]).origin === new URL(page.url()).origin)).toBe(true);
  expect(loadedScripts.length).toBeGreaterThan(0);

  await viewer.getByRole("button", { name: "Close document viewer" }).focus();
  await page.keyboard.press("Tab");
  await expect(viewer).toContainText("Displaying the original document.");
  expect(await page.evaluate(() => document.activeElement?.closest('[data-wills-viewer-dialog]') !== null)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(opener).toBeFocused();
});

test("@wills-viewer reduced motion disables viewer animation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(`**/collections/api/wills/${willId}/pdf?**`, (route) => route.fulfill({ status: 503 }));
  await openWill(page);
  await page.locator("#wills-detail").getByRole("button", { name: "View PDF" }).click();
  const viewer = page.locator('[data-wills-viewer-dialog]');
  await expect(viewer).toBeVisible();
  expect(await viewer.evaluate((element) => getComputedStyle(element).animationName)).toBe("none");
});
