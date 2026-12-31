import { test, expect } from '@playwright/test';

// Link check: every same-domain link of the start page must answer without an error status.
const START = '/';
const MAX_LINKS = 50;

test('links on the start page work', async ({ page, baseURL }) => {
  await page.goto(START);
  const origin = new URL(baseURL || page.url()).origin;
  const hrefs = await page.locator('a[href]').evaluateAll(
    (links) => links.map((a) => (a as HTMLAnchorElement).href));
  const targets = Array.from(new Set(hrefs.map((h) => h.split("#")[0])))
    .filter((h) => h.startsWith(origin))
    .slice(0, MAX_LINKS);
  const broken: string[] = [];
  for (const url of targets) {
    const res = await page.request.get(url, { maxRedirects: 5 });
    if (res.status() >= 400) broken.push(`${res.status()} ${url}`);
  }
  expect(broken, 'broken links').toEqual([]);
});
