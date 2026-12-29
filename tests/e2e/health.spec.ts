import { test, expect } from "@playwright/test";

test("@smoke @health health endpoint reports ok", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.status).toBe("ok");
  expect(body.service).toBe("collections");
  expect(typeof body.timestamp).toBe("string");
  // Deployment identity fields (no secrets): version from package.json,
  // commit from the build-time PUBLIC_COMMIT_SHA (unknown outside CI builds).
  expect(typeof body.version).toBe("string");
  expect(body.version.length).toBeGreaterThan(0);
  expect(body.commit).toMatch(/^([0-9a-f]{7,40}|unknown)$/);
});
