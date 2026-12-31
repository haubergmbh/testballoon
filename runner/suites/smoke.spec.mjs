// Is the site up? Known apps are checked at their login page, everything else at the configured address.
import { test, expect } from './_fixtures.mjs'

const LOGIN = { moodle: ['/login/index.php', '#username'], wordpress: ['/wp-login.php', '#user_login'] }[process.env.TB_APP]

if (LOGIN) {
  test(`${process.env.TB_APP} login page is reachable`, async ({ page }) => {
    const resp = await page.goto(LOGIN[0])
    expect(resp?.status(), 'login page HTTP status').toBeLessThan(400)
    await expect(page.locator(LOGIN[1])).toBeVisible()
  })
} else {
  test('target responds over HTTP', async ({ page, baseURL }) => {
    const resp = await page.goto(baseURL)
    expect(resp?.status(), 'unexpected HTTP status').toBeLessThan(400)
    expect(await page.evaluate(() => (document.body?.innerHTML ?? '').trim().length), 'the page is empty').toBeGreaterThan(0)
  })
}
