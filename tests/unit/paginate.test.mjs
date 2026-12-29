import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collectPages,
  PER_PAGE,
  MAX_PAGES,
  MAX_PAGE_ITEMS,
} from "../../scripts/ci/paginate.mjs";

test("default bounds are 10 pages × 100 items = 1000", () => {
  assert.equal(PER_PAGE, 100);
  assert.equal(MAX_PAGES, 10);
  assert.equal(MAX_PAGE_ITEMS, 1000);
});

test("collectPages stops at the first short page", async () => {
  const seen = [];
  const pages = {
    1: Array.from({ length: 100 }, (_, i) => i),
    2: [100, 101],
  };
  const items = await collectPages(async (page) => {
    seen.push(page);
    return pages[page] ?? [];
  });
  assert.deepEqual(seen, [1, 2], "page 3 must never be requested");
  assert.equal(items.length, 102);
});

test("collectPages handles a single partial page with one fetch", async () => {
  const seen = [];
  const items = await collectPages(async (page) => {
    seen.push(page);
    return page === 1 ? [1, 2, 3] : [];
  });
  assert.deepEqual(seen, [1]);
  assert.deepEqual(items, [1, 2, 3]);
});

test("collectPages accepts a full last page when a later page proves the end", async () => {
  const items = await collectPages(
    async (page) => (page === 1 ? [1, 2] : [3]),
    { perPage: 2, maxPages: 2 },
  );
  assert.equal(items.length, 3);
});

test("collectPages fails closed on a non-array page", async () => {
  await assert.rejects(
    () => collectPages(async () => ({ unexpected: true })),
    /non-array/,
  );
  await assert.rejects(() => collectPages(async () => null), /non-array/);
});

test("collectPages fails closed when every allowed page is full (cap exceeded)", async () => {
  await assert.rejects(
    () =>
      collectPages(async () => Array.from({ length: 100 }, (_, i) => i), {
        perPage: 100,
        maxPages: 10,
      }),
    /pagination cap exceeded/,
  );
});

test("collectPages propagates fetcher errors (callers fail closed)", async () => {
  await assert.rejects(
    () => collectPages(async () => { throw new Error("network down"); }),
    /network down/,
  );
});

test("collectPages validates the fetcher and bounds", async () => {
  await assert.rejects(() => collectPages(null), /getPage/);
  await assert.rejects(
    () => collectPages(async () => [], { perPage: 0 }),
    /perPage/,
  );
  await assert.rejects(
    () => collectPages(async () => [], { maxPages: -1 }),
    /maxPages/,
  );
});
