import { test, expect } from '@playwright/test';

// Visual QA evidence: captures screenshots of the affected views.
// Screenshots land in test-results/visual/ and are uploaded as CI artifacts
// for review. No committed baselines yet (documented limitation: baseline
// diffing across OSes is unreliable without a fixed rendering environment).
test('@visual home page visual capture', async ({ page }, testInfo) => {
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  await page.screenshot({ path: testInfo.outputPath('home.png'), fullPage: true });
});
