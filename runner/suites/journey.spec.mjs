// Signed in (lib/login.mjs saved the session): the login holds and the start page of the account renders.
import { test, expect } from './_fixtures.mjs'

const wordpress = process.env.TB_APP === 'wordpress'
const [home, bar, content, who] = wordpress ? ['/wp-admin/', '#wpadminbar', '#wpbody-content', 'user'] : ['/my/', '#region-main', '#region-main', 'student']

test(`${who} can log in and reach the dashboard`, async ({ page }) => {
  await page.goto(home)
  expect(new URL(page.url()).pathname, 'sent back to the login page').not.toMatch(/\/login\/|wp-login/)
  await expect(page.locator(bar)).toBeVisible()
})

test(`${who} dashboard renders`, async ({ page }) => {
  await page.goto(home)
  await expect(page.locator(content)).toBeVisible()
})
