import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const require = createRequire(import.meta.url);
const cfRoot = dirname(require.resolve("cf/package.json"));
const bundleName = (await import("node:fs/promises")).readdir(join(cfRoot, "dist"))
  .then((files) => files.find((name) => /^upload-error-[\w-]+\.mjs$/.test(name)));
const comparatorBundle = join(cfRoot, "dist", await bundleName);
const { __compareDashboardConfigForTests16167: compare } = await import(pathToFileURL(comparatorBundle));

const service = (overrides = {}) => ({
  binding: "STUDIO",
  service: "editorial-studio-preview",
  ...overrides,
});
const compareBindings = (remoteBinding, localBinding, extraRemote = {}, extraLocal = {}) => compare(
  { name: "collections", services: [remoteBinding], ...extraRemote },
  { name: "collections", services: [localBinding], ...extraLocal },
);

test("published cf comparator accepts only the API-default production metadata difference", () => {
  const result = compareBindings(service({ environment: "production" }), service());
  assert.equal(result.diff, null);
  assert.equal(result.nonDestructive, true);
});

test("published cf comparator still rejects a changed service target", () => {
  const result = compareBindings(
    service({ environment: "production" }),
    service({ service: "different-worker" }),
  );
  assert.notEqual(result.diff, null);
  assert.equal(result.nonDestructive, false);
});

test("published cf comparator still rejects non-default environments", () => {
  const result = compareBindings(service({ environment: "staging" }), service());
  assert.notEqual(result.diff, null);
  assert.equal(result.nonDestructive, false);
});

test("published cf comparator still rejects entrypoint and binding-name changes", () => {
  const entrypoint = compareBindings(
    service({ environment: "production", entrypoint: "default" }),
    service({ entrypoint: "Studio" }),
  );
  assert.notEqual(entrypoint.diff, null);
  assert.equal(entrypoint.nonDestructive, false);

  const bindingName = compareBindings(
    service({ environment: "production" }),
    service({ binding: "OTHER" }),
  );
  assert.notEqual(bindingName.diff, null);
  assert.equal(bindingName.nonDestructive, false);
});

test("published cf comparator still rejects removed bindings and unrelated drift", () => {
  const removed = compare(
    { name: "collections", services: [service({ environment: "production" })] },
    { name: "collections" },
  );
  assert.notEqual(removed.diff, null);
  assert.equal(removed.nonDestructive, false);

  const unrelated = compareBindings(
    service({ environment: "production" }),
    service(),
    { vars: { PUBLIC: "same" } },
    { vars: { PUBLIC: "changed" } },
  );
  assert.notEqual(unrelated.diff, null);
  assert.equal(unrelated.nonDestructive, false);
});

test("published cf comparator refuses normalization when another service property differs", () => {
  const result = compareBindings(
    service({ environment: "production", props: { region: "one" } }),
    service({ props: { region: "two" } }),
  );
  assert.notEqual(result.diff, null);
  assert.equal(result.nonDestructive, false);
});
