import { test, expect } from '@playwright/test';

// Page is reachable: the run's target is the base URL, so '/' is its start page.
const PATH = '/';

test('page is reachable', async ({ page }) => {
  const res = await page.goto(PATH);
  expect(res, 'no response').not.toBeNull();
  expect(res!.status(), 'HTTP status').toBeLessThan(400);
  await expect(page).toHaveTitle(/\S/);
  await expect(page.locator('body')).toBeVisible();
});
