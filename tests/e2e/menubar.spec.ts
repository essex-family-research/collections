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
    const signin = page.locator(".account .signin");
    const cta = page.locator(".account .cta");
    await expect(signin).toBeVisible();
    await expect(cta).toBeVisible();
    expect(await signin.getAttribute("href")).toBe(`/sign-in?returnTo=${ret}`);
    expect(await cta.getAttribute("href")).toBe("/wall/signup");
    const sb = await box(page, ".account .signin");
    const cb = await box(page, ".account .cta");
    expect(Math.abs(centerY(sb) - centerY(cb)), `${path} guest actions one line`).toBeLessThanOrEqual(1);
    expect(sb.x + sb.w, `${path} sign-in left of CTA`).toBeLessThanOrEqual(cb.x);
    // Canonical markup always renders the avatar button; guest CSS hides it.
    await expect(page.locator(".avatarBtn")).toBeHidden();

    // Full desktop nav.
    const nav = page.locator("#top nav");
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

test("@menubar canonical chrome: one shared header/footer from design-system artifacts", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockPages(page);

  for (const path of ["/maps", "/wills"]) {
    // Canonical trailing-slash nav/footer targets resolve.
    expect((await request.get(`${path}/`)).status()).toBe(200);
    await page.goto(path);

    // Exactly one shared header and footer; no legacy local chrome.
    await expect(page.locator("header.site-header[data-menubar]")).toHaveCount(1);
    await expect(page.locator("header")).toHaveCount(1);
    await expect(page.locator("header.site-header")).toHaveAttribute("id", "top");
    await expect(page.locator("footer.efr-footer")).toHaveCount(1);
    await expect(page.locator("footer")).toHaveCount(1);
    await expect(page.locator(".w-footer, #ef-top")).toHaveCount(0);

    // Canonical primary navigation config.
    const nav = page.locator("#top nav");
    await expect(nav).toHaveAttribute("aria-label", "Main");
    for (const [href, name] of [
      ["/", "Home"],
      ["/learning/", "Learning"],
      ["/community", "Community"],
    ] as const)
      await expect(nav.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
    for (const name of ["Collections", "Mysteries"])
      await expect(nav.getByRole("button", { name, exact: true })).toBeVisible();

    // Canonical brand logo assets (webp + srcset) exist and render.
    const logo = page.locator(".brand .logoImg");
    expect(await logo.getAttribute("src")).toBe("/collections/wood-logo-288.webp");
    expect(await logo.getAttribute("srcset")).toBe(
      "/collections/wood-logo-144.webp 144w, /collections/wood-logo-288.webp 288w",
    );
    expect(
      await logo.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0),
    ).toBe(true);

    // Canonical Collections mega links (design-system navigation.json).
    const mega = page.locator("#mega-collections");
    for (const [href, text] of [
      ["/maps/", "Maps"],
      ["/wills/", "Wills"],
      ["https://essexfr.org/search", "Search all records"],
      ["https://www.essexarchivesonline.co.uk/", "Archives"],
      ["/learning/phillimore-atlas-and-the-borders-of-essex/", "Map guides"],
      ["https://essexfr.org/contact", "Request help"],
    ] as const)
      await expect(mega.locator(`a[href="${href}"]`).first()).toHaveText(text);

    // Canonical footer: Explore/About/Sources columns, single link system.
    const foot = page.locator("footer.efr-footer");
    for (const heading of ["Explore", "About", "Sources"])
      await expect(foot.getByRole("heading", { name: heading })).toBeAttached();
    await expect(foot.locator(".foot-links")).toHaveCount(0);
    for (const href of ["/maps/", "/wills/", "/learning/", "/mysteries/"])
      await expect(foot.locator(`a[href="${href}"]`)).toBeAttached();
    expect(await foot.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain(
      "linear-gradient",
    );

    // Canonical generated CSS is live (fixed 52px bar, centred 1280 shell).
    expect(await page.locator(".site-header").evaluate((el) => getComputedStyle(el).position)).toBe(
      "fixed",
    );
    expect((await box(page, ".bar")).h).toBe(52);
    expect((await box(page, ".barInner")).w).toBeLessThanOrEqual(1280);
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

  // Current page marked inside the mega (canonical big link).
  await expect(mega.locator('.big[aria-current="page"]')).toHaveText("Wills");
  // Canonical Collections navigation config (design-system navigation.json).
  await expect(mega.locator('a.big[href="/maps/"]')).toHaveText("Maps");
  await expect(mega.locator('a.big[href="/wills/"]')).toHaveText("Wills");
  await expect(mega.locator('a[href="/wills/"]')).toHaveCount(2); // big Wills + "How to read a will"
  await expect(mega.locator('a[href="/maps/"]')).toHaveCount(2); // big Maps + "Parishes"
  await expect(mega.locator('a[href="/learning/phillimore-atlas-and-the-borders-of-essex/"]')).toBeVisible();
  await expect(mega.locator('a[href="https://essexfr.org/search"]')).toBeVisible();
  await expect(mega.locator('a[href="https://www.essexarchivesonline.co.uk/"]')).toBeVisible();
  await expect(mega.locator('a[href="https://essexfr.org/contact"]')).toBeVisible();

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

  // Canonical Mysteries navigation config (design-system navigation.json).
  expect(
    await mysteries.locator("a.big").evaluateAll((els) =>
      els.map((el) => [el.getAttribute("href"), el.textContent?.trim()]),
    ),
  ).toEqual([
    ["/mysteries/#core-parishes", "Core Parishes"],
    ["/mysteries/#ring-project", "Ring Project"],
    ["/mysteries/", "All Mysteries"],
  ]);
  await expect(mysteries.locator('a[href="/learning/#research-strategies"]')).toBeVisible();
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

test("@menubar mobile 390: canonical burger panel, auth in panel, focus/Escape/inert", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockPages(page);
  await page.goto("/wills");

  // Nav hidden, burger visible, brand text hidden <=980px, logo 32px <=480px.
  await expect(page.locator("#top nav")).toBeHidden();
  await expect(page.locator(".burger")).toBeVisible();
  await expect(page.locator(".brand span")).toBeHidden();
  const logo = await box(page, ".logoImg");
  expect(logo.w).toBe(32);
  expect(logo.h).toBe(32);

  // Canonical mobile bar: guest auth actions move into the burger panel
  // instead of sitting beside the burger; the avatar stays hidden.
  await expect(page.locator(".account .signin")).toBeHidden();
  await expect(page.locator(".account .cta")).toBeHidden();
  await expect(page.locator(".avatarBtn")).toBeHidden();
  expect((await box(page, ".bar")).h).toBe(52);
  expect(await overflow(page), "no overflow at 390").toBeLessThanOrEqual(0);

  // Burger opens the full-width frosted canonical mobile panel (mega-mobile).
  const panel = page.locator("#mega-mobile");
  const burger = page.locator(".burger");
  expect(await burger.getAttribute("aria-haspopup")).toBe("true");
  expect(await burger.getAttribute("aria-expanded")).toBe("false");
  await expect(panel).toHaveAttribute("inert", "");
  await burger.dispatchEvent("click");
  await expect(panel).toBeVisible();
  await expect(panel).not.toHaveAttribute("inert", "");
  await expect(page.locator("body")).toHaveClass(/menu-open/);
  // Wait for the .3s open transition (translateY(-10px) -> none) to settle.
  await expect.poll(() => panel.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
  const pb = await box(page, "#mega-mobile");
  expect(pb.x).toBe(0);
  expect(pb.w).toBe(390);
  expect(pb.y).toBe(52);
  await expectPageBlur(page);

  // Canonical mobile panel: Home/Learning/Community big links, collection
  // and mystery sublinks, then both guest auth actions.
  expect((await panel.locator("a.big").allTextContents()).map((t) => t.trim())).toEqual([
    "Home",
    "Learning",
    "Community",
  ]);
  for (const href of [
    "/maps/",
    "/wills/",
    "/mysteries/#core-parishes",
    "/mysteries/#ring-project",
    "/mysteries/",
  ])
    await expect(panel.locator(`a[href="${href}"]`)).toBeVisible();
  const signin = panel.locator(".mm-auth .signin");
  const cta = panel.locator(".mm-auth .cta");
  await expect(signin).toBeVisible();
  await expect(cta).toBeVisible();
  expect(await signin.getAttribute("href")).toBe("/sign-in?returnTo=%2Fwills");
  expect(await cta.getAttribute("href")).toBe("/wall/signup");
  // Stacked single column: each panel section starts below the previous one.
  const order = await panel
    .locator(".megaInner > div")
    .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().y)));
  for (let i = 1; i < order.length; i++) expect(order[i]).toBeGreaterThan(order[i - 1]);
  expect(await overflow(page), "no overflow with burger open").toBeLessThanOrEqual(0);

  // Escape closes, restores aria-expanded/inert and returns focus to trigger.
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(panel).toHaveAttribute("inert", "");
  expect(await burger.getAttribute("aria-expanded")).toBe("false");
  await expect(page.locator("body")).not.toHaveClass(/menu-open/);
  await expect(burger).toBeFocused();

  // Logged-in mobile would render logo + avatar/triangle + burger — cannot
  // be forged here (see file header).
  await expect(page.locator(".avatarBtn")).toBeHidden();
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
  const home = await box(page, '#top nav a[href="/"]');
  const community = await box(page, '#top nav a[href="/community"]');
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
  await expect(page.locator("#mega-mobile")).toBeVisible();
  await page.waitForTimeout(450);
  await page.screenshot({ path: "test-results/menubar-v11/mobile-burger-open.png" });
  await page.keyboard.press("Escape");

  // Mobile Maps burger as well (both pages ship the same panel).
  await page.goto("/maps");
  await page.locator(".burger").dispatchEvent("click");
  await expect(page.locator("#mega-mobile")).toBeVisible();
  await page.waitForTimeout(450);
  await page.screenshot({ path: "test-results/menubar-v11/mobile-burger-open-maps.png" });
});
