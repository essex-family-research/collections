import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";

/**
 * Menubar v11 (approved mockup menubar-v11.html, Michael 2026-12-30):
 * shared bar on /wills and /maps, mega dropdown behaviour, mobile burger,
 * and the synchronized 1280/22/16 shell + breadcrumb spacing standard
 * asserted equal across both pages within 1px at 1440/768/390.
 *
 * Logged-in (member) bar state is NOT covered here: forging it would
 * require the platform HMAC identity secret, which e2e must never hold.
 * The member markup is server-rendered from the same component props, so
 * it stays unverified by browser tests (documented limitation).
 */

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/wills/contracts/${name}.json`, import.meta.url), "utf8"),
  );
const search = fixture("search-default").response.body;
const facets = fixture("facets").response.body;

const oneMap = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "MAP",
  title: "A Chart of the Blackwater Estuary",
  date: "1793–1794",
  place: "Maldon, Essex",
  archive: "Essex Record Office",
  reference: "D/DU 1",
  collection: "County Maps",
  rights: "Public domain",
  status: "PUBLISHED",
  preview: "BLURRED",
  fileName: "maldon-1794.jpg",
  downloadRights: "MEMBERS_DOWNLOAD",
};

/** Keep the browser tests independent of a database and platform auth. */
async function mockPages(page: Page) {
  await page.route("**/api/wills/facets", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(facets) }),
  );
  await page.route("**/api/wills/search?*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(search) }),
  );
  await page.route("**/api/public/maps**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ items: [oneMap], nextCursor: null }) }),
  );
}

async function box(page: Page, selector: string) {
  const b = await page.locator(selector).first().boundingBox();
  expect(b, `bounding box for ${selector}`).not.toBeNull();
  return { x: Math.round(b!.x), y: Math.round(b!.y), w: Math.round(b!.width), h: Math.round(b!.height) };
}

async function overflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

/** Vertical center of a box — flex items are center-aligned, so "one line"
 * means equal centers, not equal tops (heights differ by padding). */
const centerY = (b: { y: number; h: number }) => b.y + b.h / 2;

/** The page-behind blur transitions over .35s; wait for it to settle. */
async function expectPageBlur(page: Page) {
  await expect
    .poll(() => page.locator(".page-behind").evaluate((el) => getComputedStyle(el).filter), {
      timeout: 2000,
    })
    .toContain("blur(16px)");
  const filter = await page.locator(".page-behind").evaluate((el) => getComputedStyle(el).filter);
  expect(filter).toContain("saturate(1.35)");
}

test("@menubar guest bar: one line, correct hrefs, 52px bar, Collections marked current", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockPages(page);

  for (const [path, ret] of [["/wills", "%2Fwills"], ["/maps", "%2Fmaps"]] as const) {
    await page.goto(path);

    const bar = await box(page, ".bar");
    expect(bar, `${path} bar box`).toEqual({ x: 0, y: 0, w: 1440, h: 52 });

    // Guest: Sign in + Create account on ONE line, no avatar.
    const signin = page.locator(".signin");
    const cta = page.locator(".cta");
    await expect(signin).toBeVisible();
    await expect(cta).toBeVisible();
    expect(await signin.getAttribute("href")).toBe(`/sign-in?returnTo=${ret}`);
    expect(await cta.getAttribute("href")).toBe("/wall/signup");
    const sb = await box(page, ".signin");
    const cb = await box(page, ".cta");
    expect(Math.abs(centerY(sb) - centerY(cb)), `${path} guest actions one line`).toBeLessThanOrEqual(1);
    expect(sb.x + sb.w, `${path} sign-in left of CTA`).toBeLessThanOrEqual(cb.x);
    await expect(page.locator(".avatarBtn")).toHaveCount(0);

    // Full desktop nav.
    const nav = page.locator("#ef-top nav");
    for (const name of ["Home", "Learning", "Community"])
      await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
    for (const name of ["Collections", "Mysteries"])
      await expect(nav.getByRole("button", { name, exact: true })).toBeVisible();

    // Wills/Maps are Collections: the Collections trigger is the current area.
    const collections = page.locator('[data-menu="collections"]');
    expect(await collections.getAttribute("aria-current")).toBe("true");
    expect(await collections.getAttribute("aria-haspopup")).toBe("true");
    expect(await collections.getAttribute("aria-expanded")).toBe("false");
    expect(await collections.evaluate((el) => getComputedStyle(el).fontWeight)).toBe("600");

    // Brand logo present; search-focus button dropped from the bar (mockup
    // has no search icon — search lives in the hero input).
    await expect(page.locator(".brand .logoImg")).toBeVisible();
    await expect(page.locator("#map-search-focus")).toHaveCount(0);

    expect(await overflow(page), `${path} overflow at 1440`).toBeLessThanOrEqual(0);
  }
});

test("@menubar Collections mega: full-width panel, page blur, Escape and outside click close", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockPages(page);
  await page.goto("/wills");

  const mega = page.locator("#mega-collections");
  const trigger = page.locator('[data-menu="collections"]');

  // Hover opens on hover-capable pointers (mockup behaviour).
  const hoverCapable = await page.evaluate(() => window.matchMedia("(hover:hover)").matches);
  if (hoverCapable) {
    await trigger.hover();
    await expect(mega).toBeVisible();
    await expect(mega).toHaveCSS("opacity", "1");
    expect(await trigger.getAttribute("aria-expanded")).toBe("true");
    await page.keyboard.press("Escape");
    await expect(mega).toBeHidden();
    expect(await trigger.getAttribute("aria-expanded")).toBe("false");
  }

  // Click toggles (pointer parked outside the header so hover never fires).
  await page.mouse.move(720, 600);
  await trigger.dispatchEvent("click");
  await expect(mega).toBeVisible();
  await expect(mega).toHaveCSS("opacity", "1");

  // Full-width frosted panel anchored directly under the 52px bar.
  const mb = await box(page, "#mega-collections");
  expect(mb.x).toBe(0);
  expect(mb.w).toBe(1440);
  expect(mb.y).toBe(52);
  const inner = await box(page, "#mega-collections .megaInner");
  expect(inner.w).toBe(1280);

  // Body gets menu-open; the page behind blurs + saturates per the mockup.
  await expect(page.locator("body")).toHaveClass(/menu-open/);
  await expectPageBlur(page);
  expect(await trigger.getAttribute("aria-expanded")).toBe("true");

  // Current page marked inside the mega.
  await expect(mega.locator('.big[aria-current="page"]')).toHaveText("Wills");
  // Only verified destinations (no invented Parishes/Archives/help URLs).
  await expect(mega.locator('a.big[href="/maps"]')).toBeVisible();
  await expect(mega.locator('a[href="/wills"]')).toHaveCount(2); // big + "Wills catalogue"
  await expect(mega.locator('a[href="/learning"]')).toBeVisible();
  await expect(mega.locator('a[href="/community"]')).toBeVisible();

  // Escape closes.
  await page.keyboard.press("Escape");
  await expect(mega).toBeHidden();
  await expect(page.locator("body")).not.toHaveClass(/menu-open/);
  expect(await trigger.getAttribute("aria-expanded")).toBe("false");

  // Outside click closes.
  await trigger.dispatchEvent("click");
  await expect(mega).toBeVisible();
  await page.mouse.click(720, 600);
  await expect(mega).toBeHidden();
  await expect(page.locator("body")).not.toHaveClass(/menu-open/);
});

test("@menubar Mysteries mega opens, and only one mega is open at a time", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockPages(page);
  await page.goto("/maps");

  const collections = page.locator("#mega-collections");
  const mysteries = page.locator("#mega-mysteries");
  const cTrigger = page.locator('[data-menu="collections"]');
  const mTrigger = page.locator('[data-menu="mysteries"]');

  await page.mouse.move(720, 600);
  await cTrigger.dispatchEvent("click");
  await expect(collections).toBeVisible();

  // Switching: exactly one open.
  await mTrigger.dispatchEvent("click");
  await expect(mysteries).toBeVisible();
  await expect(collections).toBeHidden();
  expect(await cTrigger.getAttribute("aria-expanded")).toBe("false");
  expect(await mTrigger.getAttribute("aria-expanded")).toBe("true");

  // Only verified Mysteries destination.
  for (const link of await mysteries.locator("a.big").all())
    expect(await link.getAttribute("href")).toBe("/mysteries");
  await expect(mysteries.locator('a[href="/learning"]')).toBeVisible();
  await expect(mysteries.locator('a[href="/community"]')).toBeVisible();

  // Toggle closes.
  await mTrigger.dispatchEvent("click");
  await expect(mysteries).toBeHidden();
  await expect(page.locator("body")).not.toHaveClass(/menu-open/);

  // Outside click closes Collections too.
  await cTrigger.dispatchEvent("click");
  await expect(collections).toBeVisible();
  await page.mouse.click(720, 600);
  await expect(collections).toBeHidden();
});

test("@menubar mobile 390: burger shown, nav hidden, one-line guest bar, burger panel links", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockPages(page);
  await page.goto("/wills");

  // Nav hidden, burger visible, brand text hidden <=980px, logo 32px <=480px.
  await expect(page.locator("#ef-top nav")).toBeHidden();
  await expect(page.locator(".burger")).toBeVisible();
  await expect(page.locator(".brand span")).toBeHidden();
  const logo = await box(page, ".logoImg");
  expect(logo.w).toBe(32);
  expect(logo.h).toBe(32);

  // Guest Sign in + Create account stay one line beside the burger.
  const sb = await box(page, ".signin");
  const cb = await box(page, ".cta");
  const bb = await box(page, ".burger");
  expect(Math.abs(centerY(sb) - centerY(cb))).toBeLessThanOrEqual(1);
  expect(Math.abs(centerY(sb) - centerY(bb))).toBeLessThanOrEqual(1);
  expect(sb.x + sb.w).toBeLessThanOrEqual(cb.x);
  expect(cb.x + cb.w).toBeLessThanOrEqual(bb.x);
  expect(await overflow(page), "no overflow at 390").toBeLessThanOrEqual(0);

  // Burger opens the full-width frosted panel with stacked big links.
  const panel = page.locator("#mega-burger");
  const burger = page.locator(".burger");
  expect(await burger.getAttribute("aria-haspopup")).toBe("true");
  expect(await burger.getAttribute("aria-expanded")).toBe("false");
  await burger.dispatchEvent("click");
  await expect(panel).toBeVisible();
  await expect(page.locator("body")).toHaveClass(/menu-open/);
  // Wait for the .3s open transition (translateY(-10px) -> none) to settle.
  await expect.poll(() => panel.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
  const pb = await box(page, "#mega-burger");
  expect(pb.x).toBe(0);
  expect(pb.w).toBe(390);
  expect(pb.y).toBe(52);
  await expectPageBlur(page);

  const links = panel.locator("a.big");
  await expect(links).toHaveCount(6);
  const texts = await links.allTextContents();
  expect(texts.map((t) => t.trim())).toEqual(["Home", "Maps", "Wills", "Learning", "Mysteries", "Community"]);
  // Stacked single column: each link starts below the previous one.
  const boxes = await links.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().y)));
  for (let i = 1; i < boxes.length; i++) expect(boxes[i]).toBeGreaterThan(boxes[i - 1]);
  expect(await overflow(page), "no overflow with burger open").toBeLessThanOrEqual(0);

  // Escape closes and resets aria-expanded.
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  expect(await burger.getAttribute("aria-expanded")).toBe("false");
  await expect(page.locator("body")).not.toHaveClass(/menu-open/);

  // Logged-in mobile would render logo + avatar/triangle + burger — cannot
  // be forged here (see file header).
  await expect(page.locator(".avatarBtn")).toHaveCount(0);
});

test("@menubar breadcrumb + 1280/22/16 shell standard equal across pages within 1px", async ({ page }) => {
  await mockPages(page);
  const report: Record<string, unknown> = {};

  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const per: Record<string, Record<string, number>> = {};

    for (const path of ["/wills", "/maps"]) {
      await page.goto(path);

      const shell = await box(page, ".page-shell");
      const bc = await box(page, ".breadcrumb");
      const main = await box(page, path === "/wills" ? ".w-main-inner" : ".m-main");
      const bar = await box(page, ".bar");

      // Breadcrumb content.
      const crumbs = page.locator(".breadcrumb");
      await expect(crumbs).toHaveAttribute("aria-label", "Breadcrumb");
      await expect(crumbs.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
      await expect(crumbs.getByText("Collections", { exact: true })).toBeVisible();
      await expect(crumbs.locator('[aria-current="page"]')).toHaveText(path === "/wills" ? "Wills" : "Maps");

      expect(bar.h, `${path} bar height @${width}`).toBe(52);
      expect(await overflow(page), `${path} overflow @${width}`).toBeLessThanOrEqual(0);

      per[path] = { shellX: shell.x, shellW: shell.w, bcX: bc.x, bcY: bc.y, mainX: main.x, mainW: main.w };
    }

    // Equality across pages (<=1px).
    for (const key of ["shellX", "shellW", "bcX", "bcY", "mainX", "mainW"] as const) {
      expect(
        Math.abs(per["/wills"][key] - per["/maps"][key]),
        `${key} wills vs maps @${width}px`,
      ).toBeLessThanOrEqual(1);
    }

    // Absolute standard: breadcrumb top = 74px desktop (52 bar + 22), 68px <=760 (52 + 16).
    const expectedTop = width <= 760 ? 68 : 74;
    expect(per["/wills"].bcY, `breadcrumb top @${width}`).toBe(expectedTop);
    expect(per["/maps"].bcY, `breadcrumb top @${width}`).toBe(expectedTop);

    // Side padding: 22px desktop / 16px <=760; at >=1280 shell is centered 1280 wide.
    const expectedLeft = width <= 760 ? 16 : width >= 1280 ? (width - 1280) / 2 + 22 : 22;
    expect(per["/wills"].bcX, `breadcrumb left @${width}`).toBe(expectedLeft);
    expect(per["/maps"].bcX, `breadcrumb left @${width}`).toBe(expectedLeft);

    if (width >= 1280) {
      expect(per["/wills"].shellW).toBe(1280);
      expect(per["/maps"].shellW).toBe(1280);
      expect(per["/wills"].mainW).toBe(1280);
      expect(per["/maps"].mainW).toBe(1280);
      // Side margin to shell CONTENT at 1440 = (1440-1280)/2 + 22 = 102px.
      expect(per["/wills"].mainX + 22).toBe(102);
      expect(per["/maps"].mainX + 22).toBe(102);
    } else {
      expect(per["/wills"].mainX).toBe(0);
      expect(per["/maps"].mainX).toBe(0);
    }

    report[width] = per;
  }

  console.log("MENUBAR_SHELL_MEASUREMENTS", JSON.stringify(report));
});

test("@menubar desktop gaps: brand-to-Home and Community-to-account measured", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockPages(page);
  await page.goto("/wills");

  const brand = await box(page, ".brand");
  const home = await box(page, '#ef-top nav a[href="/"]');
  const community = await box(page, '#ef-top nav a[href="/community"]');
  const account = await box(page, ".account");

  const brandToHome = home.x - (brand.x + brand.w);
  const communityToAccount = account.x - (community.x + community.w);
  console.log("MENUBAR_GAPS", JSON.stringify({ brandToHome, communityToAccount }));

  // Nav max-width 560 + barInner clamp(28,5vw,72) gaps keep brand and
  // account far from the nav ends at 1440.
  expect(brandToHome).toBeGreaterThanOrEqual(28);
  expect(communityToAccount).toBeGreaterThanOrEqual(28);
  // Community must not sit adjacent to the account area.
  expect(communityToAccount).toBeGreaterThan(40);

  // Breadcrumb sits directly under the bar with the 22px unit.
  const bc = await box(page, ".breadcrumb");
  expect(bc.y).toBe(74);
  expect(bc.x).toBe(102);
});

test("@menubar SSR /wills is no-store (mirrors maps SSR assertion)", async ({ request }) => {
  // L3 (partial): the SSR shell embeds a per-request member hint, so the
  // page response must never be cached — same contract maps.spec.ts asserts
  // for /maps ("page.headers()[cache-control] contains no-store").
  const res = await request.get("/wills");
  expect(res.status()).toBe(200);
  expect(res.headers()["cache-control"] ?? "").toContain("no-store");
});

test("@menubar screenshots: guest bars, Collections mega blur, mobile burger", async ({ page }) => {
  mkdirSync("test-results/menubar-v11", { recursive: true });
  await mockPages(page);

  for (const [name, width, height] of [["desktop", 1440, 1000], ["tablet", 768, 1024], ["mobile", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const pageName of ["wills", "maps"]) {
      await page.goto(`/${pageName}`);
      await page.waitForTimeout(150);
      await page.screenshot({ path: `test-results/menubar-v11/${pageName}-bar-${name}.png` });
    }
  }

  // Collections mega open with the page behind blurred (desktop + tablet).
  for (const [name, width, height] of [["desktop", 1440, 1000], ["tablet", 768, 1024]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/wills");
    await page.mouse.move(Math.floor(width / 2), Math.min(600, height - 50));
    await page.locator('[data-menu="collections"]').dispatchEvent("click");
    await expect(page.locator("#mega-collections")).toBeVisible();
    await page.waitForTimeout(450); // let the .35s blur transition settle
    await page.screenshot({ path: `test-results/menubar-v11/collections-mega-${name}.png` });
    await page.keyboard.press("Escape");
    await expect(page.locator("#mega-collections")).toBeHidden();
  }

  // Mobile burger panel open.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/wills");
  await page.locator(".burger").dispatchEvent("click");
  await expect(page.locator("#mega-burger")).toBeVisible();
  await page.waitForTimeout(450);
  await page.screenshot({ path: "test-results/menubar-v11/mobile-burger-open.png" });
  await page.keyboard.press("Escape");

  // Mobile Maps burger as well (both pages ship the same panel).
  await page.goto("/maps");
  await page.locator(".burger").dispatchEvent("click");
  await expect(page.locator("#mega-burger")).toBeVisible();
  await page.waitForTimeout(450);
  await page.screenshot({ path: "test-results/menubar-v11/mobile-burger-open-maps.png" });
});
