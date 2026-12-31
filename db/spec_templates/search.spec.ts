import { test, expect } from '@playwright/test';

// Search: adjust the term, and RESULTS if your hit list uses another element.
const START = '/';
const TERM = 'test';
const RESULTS = 'main a, [role="main"] a, article';

test('search finds results', async ({ page }) => {
  await page.goto(START);
  const box = page.getByRole('searchbox').or(page.locator('input[type="search"], input[name="q"], input[name="s"]')).first();
  await box.fill(TERM);
  await box.press('Enter');
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator(RESULTS).first()).toBeVisible();
});
