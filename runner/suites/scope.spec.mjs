// One reachability test per page of a released area.
import { readFileSync } from 'node:fs'
import { stateOf } from '../lib/page-state.mjs'
import { test, expect } from './_fixtures.mjs'

for (const url of JSON.parse(readFileSync(process.env.TB_URLS_FILE, 'utf8'))) {
  test(`reachable: ${url}`, async ({ page }, testInfo) => {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded' })
    await testInfo.attach('page-state', { contentType: 'application/json', body: JSON.stringify({ url, state: stateOf(url, resp?.status(), page.url()) }) })
    // 4xx is only a finding: a page this role may not open must not fail the whole area.
    expect(resp?.status(), `server error for ${url}`).toBeLessThan(500)
  })
}
