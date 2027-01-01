import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Phase 2 shared chrome adoption (collections): the Menubar/Footer/navigation
// are rendered from the pinned design-system artifacts; the consumer only
// supplies auth destinations, real guest/member state, and collection current
// state. No duplicate local Menubar/Footer markup, CSS, nav or script.
const {
  footerCss,
  menubarCss,
  menubarScript,
  renderFooter,
  renderMenubar,
} = await import("../../src/generated/design-system/adapters/astro.mjs");
const chrome = await import("../../src/lib/chrome.ts");

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const astroFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? astroFiles(join(dir, entry.name))
      : entry.name.endsWith(".astro")
        ? [join(dir, entry.name)]
        : [],
  );

const sourceFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "generated") return [];
      return sourceFiles(full);
    }
    return /\.(astro|css|mjs|ts)$/.test(entry.name) ? [full] : [];
  });

const WITNESS_AUTH = {
  signInUrl: "/sign-in?returnTo=%2Fwills",
  signUpUrl: "/wall/signup",
  profileUrl: "/wall/profile",
  communityUrl: "/community",
  signOutUrl: "/community",
};

test("Menubar.astro is a thin adapter; chrome module delegates to the pinned adapter", () => {
  const menubar = read("src/components/Menubar.astro");
  assert.ok(menubar.length > 0);
  assert.match(menubar, /from "\.\.\/lib\/chrome"/);
  assert.match(menubar, /renderCollectionsMenubar/);
  for (const localMarkup of ["<header", "<nav", "<section", "<script", "<style", "data-menu", "barInner", "ef-top"]) {
    assert.ok(!menubar.includes(localMarkup), `Menubar.astro must not contain local chrome markup: ${localMarkup}`);
  }

  const chromeSource = read("src/lib/chrome.ts");
  assert.match(chromeSource, /from "\.\.\/generated\/design-system\/adapters\/astro\.mjs"/);
  assert.match(chromeSource, /renderMenubar/);
  assert.match(chromeSource, /renderFooter/);

  // Canonical chrome markup comes only from the generated artifacts.
  for (const file of astroFiles(join(ROOT, "src"))) {
    const text = readFileSync(file, "utf8");
    assert.ok(!/<header|<footer/.test(text), `${file} must not hand-copy header/footer markup`);
  }
});

test("legacy local Menubar/menubar CSS/footer duplication is retired", () => {
  assert.equal(existsSync(join(ROOT, "src/styles/menubar.css")), false, "local menubar.css must be retired");
  assert.ok(!read("src/styles/wills.css").includes(".w-footer"), "local Wills footer CSS must be removed");
  assert.ok(!read("src/pages/wills.astro").includes("w-footer"), "local Wills footer markup must be removed");
  for (const file of sourceFiles(join(ROOT, "src"))) {
    const text = readFileSync(file, "utf8");
    for (const legacy of ['id="ef-top"', "mega-burger", "w-footer", "data-menu=\"burger\""]) {
      assert.ok(!text.includes(legacy), `${file} still references retired local chrome: ${legacy}`);
    }
  }
});

test("guest menubar is the canonical renderer plus collection current-state decoration only", () => {
  const canonical = renderMenubar({
    pathname: "/wills",
    session: { state: "guest" },
    auth: WITNESS_AUTH,
  });
  const html = chrome.renderCollectionsMenubar({ pathname: "/wills", member: false });
  assert.equal(html, chrome.namespaceCollectionAssets(chrome.markCollectionCurrent(canonical, "wills")));

  assert.equal((html.match(/<header/g) ?? []).length, 1);
  assert.ok(!html.includes("<footer"));
  assert.ok(html.includes('<header id="top" class="site-header" data-menubar'));
  assert.ok(html.includes('data-menubar-session="guest"'));
  assert.ok(html.includes('data-session-state="guest"'));
  assert.ok(html.includes('nav aria-label="Main"'));
  // Canonical brand assets, served from the same-domain /collections/ namespace.
  assert.ok(html.includes('src="/collections/wood-logo-288.webp"'));
  assert.ok(html.includes('/collections/wood-logo-144.webp 144w, /collections/wood-logo-288.webp 288w'));
  assert.ok(!html.includes('src="/wood-logo-288.webp"'));
  // Canonical primary + mega navigation.
  for (const href of [
    'href="/"',
    'href="/learning/"',
    'href="/community"',
    'href="/maps/"',
    'href="/wills/"',
    'href="https://essexfr.org/search"',
    'href="/learning/phillimore-atlas-and-the-borders-of-essex/"',
  ]) {
    assert.ok(html.includes(href), `canonical nav link missing: ${href}`);
  }
  // Same-origin collections auth destinations (existing contracts).
  assert.ok(html.includes('href="/sign-in?returnTo=%2Fwills"'));
  assert.ok(html.includes('href="/wall/signup"'));
  assert.ok(html.includes('href="/wall/profile"'));
  assert.ok(!html.includes('href="#"'));
  assert.ok(!html.includes("ef-top"));

  // The current collection area + page link are marked (only allowed decoration).
  assert.ok(
    html.includes('data-menu="collections" class="current" aria-current="true"') ||
      html.includes('<button type="button" class="current" aria-current="true" data-menu="collections"'),
  );
  assert.ok(html.includes('<a class="big" href="/wills/" aria-current="page">Wills</a>'));
  assert.ok(!html.includes('<a class="big" href="/maps/" aria-current="page">Maps</a>'));
});

test("collection current state and sign-in return path follow /maps and /wills (with trailing slash)", () => {
  assert.equal(chrome.collectionKey("/maps"), "maps");
  assert.equal(chrome.collectionKey("/maps/"), "maps");
  assert.equal(chrome.collectionKey("/wills"), "wills");
  assert.equal(chrome.collectionKey("/wills/"), "wills");
  assert.equal(chrome.collectionKey("/"), null);

  const maps = chrome.renderCollectionsMenubar({ pathname: "/maps", member: false });
  assert.ok(maps.includes('href="/sign-in?returnTo=%2Fmaps"'));
  assert.ok(maps.includes('<a class="big" href="/maps/" aria-current="page">Maps</a>'));
  assert.ok(!maps.includes('href="/wills/" aria-current="page"'));
  assert.ok(maps.includes('class="current" aria-current="true" data-menu="collections"'));

  const slash = chrome.renderCollectionsMenubar({ pathname: "/wills/", member: false });
  assert.equal(slash, chrome.renderCollectionsMenubar({ pathname: "/wills", member: false }));

  const other = chrome.renderCollectionsMenubar({ pathname: "/", member: false });
  // Canonical active state still works (Home on /), but the collections
  // trigger/page links are not marked outside collection pages.
  assert.ok(other.includes('<a href="/" class="current" aria-current="page">Home</a>'));
  assert.ok(!other.includes('class="current" aria-current="true" data-menu="collections"'));
  assert.ok(!other.includes('aria-current="page">Maps</a>'));
  assert.ok(!other.includes('aria-current="page">Wills</a>'));
});

test("member session keeps real authenticated state honestly (no fabricated name or sub)", () => {
  const html = chrome.renderCollectionsMenubar({ pathname: "/wills", member: true });
  const canonical = renderMenubar({
    pathname: "/wills",
    session: { state: "authenticated", name: "Signed in" },
    auth: WITNESS_AUTH,
  });
  assert.equal(html, chrome.namespaceCollectionAssets(chrome.markCollectionCurrent(canonical, "wills")));

  assert.ok(html.includes('data-session-state="authenticated"'));
  assert.ok(html.includes("&quot;logged&quot;:true"));
  assert.ok(html.includes("Signed in"));
  assert.ok(!html.includes("&quot;sub&quot;"));
  assert.ok(!html.includes("Benjamin Wood"));
  assert.ok(!html.includes("bjmw123"));
  // Account menu uses the same real destinations as the previous menubar.
  assert.ok(html.includes('href="/wall/profile"'));
  assert.ok(html.includes('href="/community"'));
  assert.ok(html.includes(">Sign Out</a>"));

  // Canonical CSS toggles the two honest states without any local bar CSS.
  assert.match(menubarCss, /\[data-session-state='authenticated'\] \.signin/);
  assert.match(menubarCss, /\[data-session-state='authenticated'\] \.avatarBtn/);
  assert.match(menubarCss, /\.site-header \.avatarBtn\s*\{[^}]*display: none/);
});

test("Footer, CSS and behaviour are the canonical generated artifacts", () => {
  const footer = chrome.renderCollectionsFooter();
  assert.equal(footer, chrome.namespaceCollectionAssets(renderFooter({})));
  assert.ok(footer.includes('src="/collections/logo-wood.svg"'));
  assert.ok(!footer.includes('src="/logo-wood.svg"'));
  assert.equal(chrome.footerCss, footerCss);
  assert.equal(chrome.menubarCss, menubarCss);
  assert.equal(chrome.menubarScript, menubarScript);

  assert.ok(footer.includes('<footer class="efr-footer">'));
  for (const heading of ["Explore", "About", "Sources"]) {
    assert.ok(footer.includes(`<h3>${heading}</h3>`), `footer column missing: ${heading}`);
  }
  for (const href of ["/maps/", "/wills/", "/learning/", "/mysteries/"]) {
    assert.ok(footer.includes(`href="${href}"`), `footer link missing: ${href}`);
  }
  assert.ok(!footer.includes("foot-links"), "no duplicate hidden link row");
  assert.ok(!footer.includes("w-footer"));

  // Canonical behaviour: inert closed panels, focus return on Escape,
  // session hook for the real model; never probes a session endpoint.
  for (const marker of ["inert", "Escape", "focus()", "essexfr:session", "data-menubar"]) {
    assert.ok(menubarScript.includes(marker), `canonical behaviour missing: ${marker}`);
  }
  assert.ok(!/fetch\s*\(/.test(menubarScript));
});

test("canonical public logo assets exist for the shared Menubar/Footer", () => {
  for (const rel of ["public/collections/wood-logo-288.webp", "public/collections/wood-logo-144.webp", "public/collections/logo-wood.svg"]) {
    const path = join(ROOT, rel);
    assert.ok(existsSync(path), `${rel} missing`);
    assert.ok(statSync(path).size > 0, `${rel} empty`);
  }
  assert.ok(readFileSync(join(ROOT, "public/collections/wood-logo-288.webp")).subarray(0, 4).toString("ascii") === "RIFF");
  assert.ok(read("public/collections/logo-wood.svg").includes("<svg"));
});

test("maps and wills pages mount the shared styles, script and footer exactly once", () => {
  for (const rel of ["src/pages/maps.astro", "src/pages/wills.astro"]) {
    const source = read(rel);
    assert.ok(source.includes('import "../generated/design-system/tokens.css";'), `${rel} tokens import`);
    assert.ok(source.includes('import "../styles/shell.css";'), `${rel} shell css import`);
    assert.ok(source.includes('import Menubar from "../components/Menubar.astro";'), `${rel} Menubar import`);
    for (const symbol of ["footerCss", "menubarCss", "menubarScript", "renderCollectionsFooter"]) {
      assert.ok(source.includes(symbol), `${rel} missing ${symbol}`);
    }
    assert.ok(source.includes("<style is:global set:html={menubarCss} />"), `${rel} menubar CSS mount`);
    assert.ok(source.includes("<style is:global set:html={footerCss} />"), `${rel} footer CSS mount`);
    assert.ok(source.includes("<script is:inline set:html={menubarScript} />"), `${rel} behaviour mount`);
    assert.ok(source.includes("<Fragment set:html={footerHtml} />"), `${rel} footer render`);
    assert.equal((source.match(/<Menubar\b/g) ?? []).length, 1, `${rel} single Menubar`);
    assert.ok(!source.includes("<footer"), `${rel} no local footer markup`);
    assert.ok(!source.includes("<header"), `${rel} no local header markup`);

    // Styles live in <head>; header is immediately followed by .page-behind so
    // the canonical `.site-header + .page-behind` pair works; behaviour runs
    // after the page-behind wrapper.
    assert.ok(source.indexOf("<style is:global set:html={menubarCss} />") < source.indexOf("</head>"));
    assert.match(source, /<Menubar member=\{member\} \/>\s*<div class="page-behind">/);
    assert.ok(
      source.indexOf("<script is:inline set:html={menubarScript} />") >
        source.indexOf("<!-- /.page-behind"),
    );
  }

  const shell = read("src/styles/shell.css");
  for (const marker of [".page-shell", ".breadcrumb", "var(--efr-menubar-height", "overflow-x: clip", "prefers-reduced-motion"]) {
    assert.ok(shell.includes(marker), `shell.css missing ${marker}`);
  }
});
