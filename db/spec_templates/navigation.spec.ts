import { test, expect } from '@playwright/test';

// Click through the navigation: adjust NAV_LINKS if your menu is not a <nav> or role=navigation element.
const START = '/';
const NAV_LINKS = 'nav a[href], [role="navigation"] a[href]';
const MAX_ITEMS = 10;

test('main navigation pages load', async ({ page, baseURL }) => {
  await page.goto(START);
  const origin = new URL(baseURL || page.url()).origin;
  const hrefs = await page.locator(NAV_LINKS).evaluateAll(
    (links) => links.map((a) => (a as HTMLAnchorElement).href));
  const targets = Array.from(new Set(hrefs))
    .filter((h) => h.startsWith(origin) && !h.includes('#'))
    .slice(0, MAX_ITEMS);
  expect(targets.length, 'no navigation links found').toBeGreaterThan(0);
  for (const url of targets) {
    await test.step(url, async () => {
      const res = await page.goto(url);
      expect(res!.status(), url).toBeLessThan(400);
      await expect(page.locator('body')).toBeVisible();
    });
  }
});
