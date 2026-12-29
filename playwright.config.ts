import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright drives a production build served by `astro preview`.
 * Run `npm run build` first (CI reuses the `build` job's artifacts so no
 * duplicate production build is executed).
 *
 * Targeted selection examples:
 *   npm run test:e2e -- --grep @smoke
 *   npm run test:e2e -- --grep @health
 *   npm run test:e2e -- --grep @home
 *   npm run test:e2e -- --grep @visual
 */
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never" }]]
    : [["list"]],
  use: {
    baseURL: "http://localhost:44322",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "npm run preview -- --ignore-lock --port 44322",
    url: "http://localhost:44322/api/health",
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
