import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Lane A tasks 2.1/2.2/2.4: markup renderers — mockup-aligned output, the
// frozen VIEWER_ATTR handoff to lane C, escaping, forbidden-field leakage,
// and loading/empty/error state panels.
const R = await import("../../src/scripts/wills/render.ts");
const I = await import("../../src/scripts/wills/icons.ts");
const C = await import("../../src/lib/wills/contracts.ts");

const sample = JSON.parse(
  readFileSync(new URL("../fixtures/wills/public-sample.json", import.meta.url), "utf8"),
);
const searchFx = JSON.parse(
  readFileSync(new URL("../fixtures/wills/contracts/search-default.json", import.meta.url), "utf8"),
);

// Project approved public rows exactly as the API would (drop manifest-only
// fields); drafts never reach the renderer.
const published = sample.rows
  .filter((row) => row.state === "published")
  .map(({ sourceId, state, ...rest }) => rest);

const fairweather = published.find((row) => row.surname === "Fairweather");
const vellacott = published.find((row) => row.surname === "Vellacott"); // hasPdf=false
const elmsworth = published.find((row) => row.surname === "Elmsworth"); // nulls everywhere

test("renderCard carries the frozen VIEWER_ATTR handoff for lane C", () => {
  const html = R.renderCard(fairweather);
  assert.ok(html.includes(`${C.VIEWER_ATTR.action}="download"`));
  assert.ok(html.includes(`${C.VIEWER_ATTR.willId}="${fairweather.id}"`));
  assert.ok(html.includes(`${C.VIEWER_ATTR.hasPdf}="true"`));
  assert.ok(!html.includes(" disabled"), "hasPdf=true must stay enabled");
});

test("hasPdf=false renders controls disabled with an explanation", () => {
  for (const html of [R.renderCard(vellacott), R.renderRow(vellacott), R.renderDetail(vellacott)]) {
    assert.ok(html.includes(`${C.VIEWER_ATTR.hasPdf}="false"`));
    assert.ok(/\sdisabled/.test(html), "control must be natively disabled");
    assert.ok(
      html.includes("no digitised PDF"),
      "a screen-reader explanation must accompany the disabled control",
    );
  }
});

test("renderDetail exposes both view and download viewer actions", () => {
  const html = R.renderDetail(fairweather);
  assert.ok(html.includes(`${C.VIEWER_ATTR.action}="view"`));
  assert.ok(html.includes(`${C.VIEWER_ATTR.action}="download"`));
  assert.ok(html.includes(`${C.VIEWER_ATTR.willId}="${fairweather.id}"`));
  assert.ok(html.includes("View PDF") && html.includes("Download PDF"));
  assert.ok(html.includes(`data-copy="${fairweather.reference}"`));
});

test("all interpolated values are HTML-escaped", () => {
  const hostile = {
    ...fairweather,
    surname: `<script>alert("x")</script>`,
    firstName: `"><img src=x onerror=1>`,
    reference: `a'b&c`,
  };
  for (const html of [R.renderCard(hostile), R.renderRow(hostile), R.renderDetail(hostile)]) {
    assert.ok(!html.includes("<script>"), "raw script tag leaked");
    assert.ok(!html.includes("<img"), "raw img tag leaked");
    assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(html.includes("&lt;img"));
    assert.ok(html.includes("&quot;"));
    assert.ok(html.includes("&#39;"));
  }
});

test("renderers never emit private/manifest fields, even if present", () => {
  const poisoned = {
    ...fairweather,
    r2Key: "private/r2/key",
    objectKey: "bucket/object",
    storageKey: "storage/key",
    pdfUrl: "https://r2.example/will.pdf",
    sourceId: { archive: "EX" },
    sourceRecordId: "EX-1603-A00142",
    memberId: "m-1",
    sessionId: "s-1",
    email: "member@example.com",
  };
  const html =
    R.renderCard(poisoned) + R.renderRow(poisoned) + R.renderDetail(poisoned);
  for (const forbidden of [
    "private/r2/key", "bucket/object", "storage/key", "r2.example",
    "sourceId", "sourceRecordId", "memberId", "sessionId", "member@example.com",
  ]) {
    assert.ok(!html.includes(forbidden), `leaked ${forbidden}`);
  }
});

test("published sample rows render with no forbidden fields at all", () => {
  const html =
    published.map((row) => R.renderCard(row) + R.renderRow(row) + R.renderDetail(row)).join("");
  for (const forbidden of ["r2Key", "objectKey", "storageKey", "pdfUrl", "sourceId", "draft"]) {
    assert.ok(!html.includes(forbidden), `leaked ${forbidden}`);
  }
  for (const row of published) {
    assert.ok(html.includes(`data-will-id="${row.id}"`));
  }
});

test("contract fixture items render their opaque ids and references", () => {
  for (const item of searchFx.response.body.items) {
    const html = R.renderCard(item);
    assert.ok(html.includes(`data-will-id="${item.id}"`));
    assert.ok(html.includes(`data-copy="${item.reference}"`));
    assert.ok(html.includes(`${C.VIEWER_ATTR.hasPdf}="${item.hasPdf ? "true" : "false"}"`));
  }
});

test("null-safe rendering for nullable contract fields", () => {
  // year/century/parish/county/archive/reference may all be null.
  const card = R.renderCard(vellacott);
  assert.ok(!card.includes("w-year-pill"), "no year pill without a year");
  const sparseCard = R.renderCard(elmsworth);
  assert.ok(R.renderCard({ ...elmsworth, parish: null, county: null }).includes("Place not recorded"));
  assert.ok(sparseCard.includes("Reference not recorded"));
  assert.ok(!sparseCard.includes("data-copy"), "no copy control without a reference");

  const row = R.renderRow(vellacott); // year null
  assert.ok(row.includes("—"), "unknown year renders an em dash");

  const detail = R.renderDetail(elmsworth);
  assert.ok(!detail.includes("data-copy"));
  assert.ok(detail.includes("—"), "null detail values render an em dash");
});

test("centuryLabel handles ordinals incl. 11/12/13 and null", () => {
  assert.equal(R.centuryLabel(17), "17th century");
  assert.equal(R.centuryLabel(18), "18th century");
  assert.equal(R.centuryLabel(21), "21st century");
  assert.equal(R.centuryLabel(22), "22nd century");
  assert.equal(R.centuryLabel(23), "23rd century");
  assert.equal(R.centuryLabel(11), "11th century");
  assert.equal(R.centuryLabel(12), "12th century");
  assert.equal(R.centuryLabel(13), "13th century");
  assert.equal(R.centuryLabel(31), "31st century");
  assert.equal(R.centuryLabel(null), "Date unknown");
  assert.equal(R.centuryFacetLabel(C.CENTURY_UNKNOWN), "Date unknown");
  assert.equal(R.centuryFacetLabel("17"), "17th century");
});

test("fullName and year/century derivation follow the contract", () => {
  assert.equal(R.fullName(fairweather), "Fairweather, Martha");
  assert.equal(R.fullName(vellacott), "Vellacott");
  // century falls back to centuryOf(year) when the field is null
  assert.equal(R.centuryLabel(C.centuryOf(1603)), "17th century");
  assert.equal(R.renderYearPill(vellacott), "");
});

test("empty / not-found panels offer a way forward", () => {
  const empty = R.renderEmptyState();
  assert.ok(empty.includes("No wills match that search."));
  assert.ok(empty.includes("data-clear-all"));

  const missing = R.renderNotFoundState();
  assert.ok(missing.includes("data-detail-close"));
  assert.ok(missing.includes("isn’t available"));

  const unavailable = R.renderDetailUnavailableState();
  assert.ok(unavailable.includes("data-retry-detail"));
  assert.ok(unavailable.includes("temporarily unavailable"));
});

test("error panel maps 400/429/503 to distinct retryable states", () => {
  const rate = R.renderErrorState({
    code: "rate_limited",
    message: "Too many requests.",
    retryAfter: 60,
  });
  assert.ok(rate.includes("data-retry"));
  assert.ok(rate.includes("Try again"));
  assert.ok(rate.includes("60 seconds"), "Retry-After must reach the visitor");
  assert.ok(rate.includes("Too many searches"));

  const down = R.renderErrorState({ code: "service_unavailable", message: "Search is temporarily unavailable." });
  assert.ok(down.includes("data-retry"));
  assert.ok(down.includes("temporarily unavailable"));

  const invalid = R.renderErrorState({ code: "invalid_request", message: "Invalid search parameter." });
  assert.ok(invalid.includes("data-retry"));
  assert.ok(invalid.includes("couldn’t be run"));

  // Error text is escaped like everything else.
  const hostile = R.renderErrorState({
    code: "invalid_request",
    message: "<img src=x onerror=1>",
  });
  assert.ok(!hostile.includes("<img"));
});

test("skeleton and layout rendering", () => {
  assert.equal((R.renderSkeleton(4).match(/class="w-skel"/g) ?? []).length, 4);
  const grid = R.renderResults(published, "grid");
  const list = R.renderResults(published, "list");
  assert.equal((grid.match(/class="w-card"/g) ?? []).length, published.length);
  assert.equal((list.match(/class="w-row"/g) ?? []).length, published.length);
  assert.equal(R.renderResults([], "grid"), "");
});

test("icons are local inline SVG — no remote assets", () => {
  for (const name of ["search", "copy", "eye", "download", "map-pin", "archive"]) {
    const svg = I.iconSvg(name, { size: 20 });
    assert.ok(svg.includes("<svg"));
    assert.ok(svg.includes('aria-hidden="true"'));
    assert.ok(!svg.includes("http"), `${name} must not reference remote assets`);
  }
  assert.equal(I.occupationIconName("Yeoman"), "wheat");
  assert.equal(I.occupationIconName("Blacksmith"), "hammer");
  assert.equal(I.occupationIconName("Nuncupative Will"), "scroll");
  assert.equal(I.occupationIconName(null), "user");
});
