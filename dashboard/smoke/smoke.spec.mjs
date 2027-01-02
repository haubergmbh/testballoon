// Browser tests of the built app against the canned answers of serve.py: pages render, no errors in the console.
// The language is fixed to English, so the CI browser does not decide it. The sidebar and the phone menus carry the same labels, so
// tests name the container they mean.
import { test, expect } from '@playwright/test'

const BASE = 'http://127.0.0.1:8099/'

async function pinEnglish(page) {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('sqa.lang', 'en')
    } catch {
      /* ignore */
    }
  })
}

// Close the account/global burger by clicking its full-screen backdrop (top-left, clear of the dropdown).
async function closeMenu(page) {
  await page.locator('.sqa-menu-backdrop').click({ position: { x: 10, y: 10 } })
}

// The menu behind the three dots of a row or a card head.
const openRowMenu = (scope) => scope.getByRole('button', { name: /^More actions/ }).click()
// The websites to choose from in the head of a section, the one with the newest run first.
const websites = (page, ...hosts) =>
  page.route('**/api/sites?*', (route) => route.fulfill({ json: hosts.map((h, i) => ({ site: h, runs: 1, hidden: 0, last: `2026-12-2${8 - i}T08:00:00Z` })) }))
const savedCard = (page) => page.locator('.sqa-card', { has: page.getByRole('heading', { name: /^(Saved tests|Archive)/ }) })

// The start dialog of a load test has steps: on to the last one.
async function toStart(dialog) {
  while (await dialog.getByRole('button', { name: 'Next' }).count()) await dialog.getByRole('button', { name: 'Next' }).click()
}

// Opens the menu "AI tools" of an open run and returns its entry.
async function aiEntry(page, name) {
  await page.getByRole('button', { name: 'AI tools' }).click()
  return page.locator('.sqa-action-menu').getByRole('button', { name })
}

test('dashboard SPA mounts, tabs render, no JS errors', async ({ page }) => {
  const errors = []
  // Real JS crashes (uncaught exceptions) always fail; console errors fail EXCEPT resource-load 404s
  // (fonts/favicon) which are network noise, not render regressions.
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('Failed to load resource')) {
      errors.push('console: ' + m.text())
    }
  })

  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })

  // The app shell mounted (brand wordmark) + the Overview section in the sidebar area nav.
  await expect(page.getByRole('img', { name: 'TestBalloon', exact: true })).toBeVisible()
  const sidebar = page.locator('.sqa-sidenav')
  await expect(sidebar.getByRole('button', { name: 'Overview' })).toBeVisible()
  // The SEO & Speed (Lighthouse) section renders in the sidebar.
  await expect(sidebar.getByRole('button', { name: 'SEO & Speed', exact: true })).toBeVisible()

  // The QA section starts with its runs: the start button, the waiting test in the same list and the visible
  // timezone caption.
  await sidebar.getByRole('button', { name: 'QA', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Set up test' })).toBeVisible()
  await expect(page.locator('.sqa-run-row')).toHaveCount(1)
  await expect(page.locator('.sqa-run-row').getByRole('button', { name: 'Stop' })).toBeVisible()
  await expect(page.getByText(/^Times in /)).toBeVisible()

  // Every product starts its own runs.
  for (const name of ['Load test', 'Security', 'Accessibility', 'SEO & Speed']) {
    await sidebar.getByRole('button', { name, exact: true }).click()
    await expect(page.getByRole('button', { name: 'Set up test' })).toBeVisible()
  }
  await sidebar.getByRole('button', { name: 'QA', exact: true }).click()

  // A plugin page is a sub-item of its section: selecting QA auto-expands the sidebar group.
  await sidebar.getByRole('button', { name: 'Example page' }).click()
  await expect(page.getByText('Domain app.example.com, verified')).toBeVisible()

  // Account + Settings are account-level → reached via the top-right burger menu (both viewports).
  const menu = page.locator('.sqa-menu-dropdown')
  await page.getByRole('button', { name: 'Main menu' }).click()
  await menu.getByRole('button', { name: 'Account' }).click()

  await page.getByRole('button', { name: 'Main menu' }).click()
  await menu.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('button', { name: 'AI provider' })).toBeVisible()
  // The queue stands on the overview, tags are an Enterprise feature.
  await expect(page.getByText(/queue/i)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Tags' })).toHaveCount(0)

  expect(errors, errors.join('\n')).toEqual([])
})

test('overview: the queue of all sections, waiting tests first, cancel, results after the end', async ({ page }) => {
  await pinEnglish(page)
  let tasks = [
    { task_uuid: 'w-1', kind: 'qa', status: 'running', created: '2026-12-27T09:00:00Z' },
    { task_uuid: 'w-2', kind: 'security', status: 'queued', created: '2026-12-27T09:01:00Z', line: { place: 2, behind: 'accessibility' } },
    { task_uuid: 'f-1', kind: 'lighthouse', status: 'failed', created: '2026-12-27T08:59:00Z', safe_error: 'The website did not answer.' },
  ]
  await page.route('**/api/run/list', (route) => route.fulfill({ json: { runs: tasks } }))
  await page.route('**/api/run/cancel', (route) => {
    tasks[1].status = 'cancelled'
    return route.fulfill({ json: { status: 'cancelled' } })
  })
  await page.goto(BASE, { waitUntil: 'load' })
  const queue = page.locator('.sqa-card').filter({ hasText: 'Queue and latest runs' })
  const rows = queue.locator('.sqa-run-row')
  await expect(rows.nth(0)).toContainText('Running')
  await expect(rows.nth(1)).toContainText('Security')
  await expect(rows.nth(1)).toContainText('Number 2 in the queue.')
  await expect(rows.nth(1).getByRole('link', { name: 'Show the running test' })).toHaveAttribute('href', /accessibility/)
  await expect(rows.nth(2)).toContainText('The website did not answer.')
  expect(await rows.count()).toBeLessThanOrEqual(7) // two open ones and the five newest finished ones
  await rows.nth(1).getByRole('button', { name: 'Stop' }).click()
  await expect(queue.getByRole('button', { name: 'Stop' })).toHaveCount(1)
  await expect(rows.filter({ hasText: 'Stopped' })).toHaveCount(1) // a stopped test stays in the list
  const reload = page.waitForRequest((r) => r.url().includes('/api/qa-runs'), { timeout: 15_000 })
  tasks = []
  await reload // a finished test leaves the queue, so the runs are loaded again
  await expect(queue.getByText('Nothing is waiting to run right now.')).toBeVisible()
})

test('a test that finishes before its stop arrives says so', async ({ page }) => {
  await pinEnglish(page)
  let tasks = [{ task_uuid: 'late-stop', kind: 'accessibility', status: 'running', created: '2026-12-28T09:00:00Z' }]
  let runs = []
  await page.route('**/api/run/list', (route) => route.fulfill({ json: { runs: tasks } }))
  await page.route('**/api/run/cancel', (route) => route.fulfill({ json: { status: 'cancelling' } }))
  await page.route(/\/api\/qa-runs\?.*suite=accessibility/, (route) => route.fulfill({ json: runs }))
  await page.goto(BASE + 'accessibility', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  runs = [
    {
      id: 77,
      run_uuid: 'late-stop',
      suite: 'accessibility',
      status: 'passed',
      target: 'https://app.example.com/',
      created_at: '2026-12-28T09:00:10Z',
      duration_ms: 9000,
      passed: 1,
      failed: 0,
      skipped: 0,
      origin: 'manual',
      hidden: false,
      kpis: { severity_counts: {}, findings_total: 0 },
    },
  ]
  tasks = []
  await expect(page.getByText('The test had already finished before it could be stopped.')).toBeVisible({ timeout: 15_000 })
})

test('overview: queue and latest runs lead to the result or the section', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/run/list', (route) =>
    route.fulfill({
      json: {
        runs: [
          { task_uuid: 'w-1', kind: 'qa', status: 'running', created: '2026-12-27T09:00:00Z' },
          { task_uuid: 'w-2', kind: 'performance', status: 'queued', created: '2026-12-27T09:01:00Z' },
          { task_uuid: 'f-1', kind: 'lighthouse', status: 'failed', created: '2026-12-27T08:59:00Z', safe_error: 'The website did not answer.' },
        ],
      },
    }),
  )
  await page.route('**/api/load/live?*', (route) =>
    route.fulfill({
      json: {
        run_uuid: 'w-2',
        status: 'queued',
        error_code: '',
        target: 'app.example.com',
        samples: [],
        params: { threads: 5, rampup: 0, duration: 60, zones: ['nbg1'], path: '/', plan: '' },
      },
    }),
  )
  const runs = await (await page.request.get(BASE + 'api/qa-runs?suite=accessibility')).json()
  await page.route(/\/api\/qa-runs(\?(?!.*suite=\w).*)?$/, (route) => route.fulfill({ json: runs }))
  await page.goto(BASE, { waitUntil: 'load' })
  const rows = page.locator('.sqa-card').filter({ hasText: 'Queue and latest runs' }).locator('.sqa-run-row')
  await rows
    .filter({ has: page.getByRole('button', { name: /^Open result/ }) })
    .first()
    .getByRole('button')
    .click()
  await expect(page).toHaveURL(BASE + 'accessibility/runs/run-aaa')
  await expect(page.getByText(/Run detail/)).toBeVisible()
  await page.goBack()
  await rows
    .nth(1)
    .getByRole('button', { name: /^Open section/ })
    .click()
  await expect(page).toHaveURL(BASE + 'loadtest')
  await page.goBack()
  await rows.nth(0).getByText('Running').click() // the whole row reacts to the mouse
  await expect(page).toHaveURL(BASE + 'qa')
  await page.goBack()
  // Without a result there is nothing to open, the reason stands in the row.
  await expect(rows.filter({ hasText: 'The website did not answer.' }).getByRole('button')).toHaveCount(0)
})

// The tile stays above an opened result and describes that run; its button and the back button lead back to the runs.
test('last run: the result takes the place of the runs, an older run stands in the tile, tests start from the head', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'accessibility', { waitUntil: 'load' })
  const rows = page.locator('.sqa-run-row')
  const last = page.getByRole('region', { name: 'Last run' })
  await expect(rows).toHaveCount(2)
  await expect(last.getByRole('button')).toHaveText(['Open result'])
  await last.getByRole('button', { name: 'Open result' }).click()
  await expect(page).toHaveURL(BASE + 'accessibility/runs/run-aaa')
  await expect(page.locator('.sqa-result')).toBeVisible()
  await expect(rows).toHaveCount(0)
  await page.getByRole('button', { name: 'All runs' }).click()
  await expect(page).toHaveURL(BASE + 'accessibility')
  await expect(rows).toHaveCount(2)
  await expect(page.locator('.sqa-result')).toHaveCount(0)

  await rows
    .last()
    .getByRole('button', { name: /^Open details/ })
    .click()
  await expect(page).toHaveURL(BASE + 'accessibility/runs/run-bbb')
  await expect(page.getByRole('region', { name: 'Older run' })).toContainText('29')
  await expect(last).toHaveCount(0)
  await page.goBack()
  await expect(last).toBeVisible()
  await expect(rows).toHaveCount(2)

  for (const path of ['accessibility', 'accessibility/runs/run-aaa', 'accessibility/compare', 'accessibility/reports', 'accessibility/settings', 'qa/tests']) {
    await page.goto(BASE + path, { waitUntil: 'load' })
    await expect(page.locator('.sqa-area-head').getByRole('button', { name: 'Set up test' })).toBeVisible()
  }
  await page.goto(BASE + 'monitoring', { waitUntil: 'load' })
  await expect(page.locator('.sqa-area-head')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Set up test' })).toHaveCount(0)
})

// Every section and every run has its own address (routes.js): links, reload and the back button work.
test('addresses: section and run links, back button, reload, unknown path', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  await expect(page.getByText(/Run detail/)).toBeVisible()
  await expect(page.getByText('Buttons must have discernible text', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(BASE + 'accessibility/runs/run-aaa')

  const sidebar = page.locator('.sqa-sidenav')
  await sidebar.getByRole('button', { name: 'Security', exact: true }).click()
  await expect(page).toHaveURL(BASE + 'security')
  await expect(page.getByText(/Run detail/)).toBeHidden()
  await page.goBack()
  await expect(page.getByText(/Run detail/)).toBeVisible()

  // A run link in the wrong section moves to the right one; the way back leads to the list.
  await page.goto(BASE + 'qa/runs/run-aaa', { waitUntil: 'load' })
  await expect(page).toHaveURL(BASE + 'accessibility/runs/run-aaa')
  await page.getByRole('button', { name: 'All runs' }).click()
  await expect(page).toHaveURL(BASE + 'accessibility')
  await page
    .locator('.sqa-run-row')
    .getByRole('button', { name: /^Open details/ })
    .last()
    .click()
  await expect(page).toHaveURL(BASE + 'accessibility/runs/run-bbb')
  await page.reload()
  await expect(page).toHaveURL(BASE + 'accessibility/runs/run-bbb')

  await page.goto(BASE + 'nope', { waitUntil: 'load' })
  await expect(page).toHaveURL(BASE)
  await expect(page.getByText('This page does not exist here.')).toBeVisible()
  await page.reload()
  await expect(page.locator('main')).toBeVisible()
  await expect(page.getByText('This page does not exist here.')).toHaveCount(0)
})

test('overview: without a proven domain it leads to the domains page, typed addresses are understood', async ({ page }) => {
  await ownRunner(page)
  let targets = []
  let asked = ''
  await page.route('**/api/target/list', (route) => route.fulfill({ json: { file: 'tb-uuid.txt', targets } }))
  await page.route('**/api/target/token', (route) => {
    asked = route.request().postDataJSON().domain
    return route.fulfill({ json: { domain: asked, file: 'tb-uuid.txt', token: 'abc' } })
  })
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Open domains' }).click()
  await expect(page).toHaveURL(/\/domains$/)
  await page.locator('#rp-domain').fill('https://www.müller.example/kurse?a=1')
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect.poll(() => asked).toBe('www.xn--mller-kva.example')
  targets = [{ domain: 'app.example.com', verified_at: '2026-12-01T00:00:00Z' }]
  await page.goto(BASE, { waitUntil: 'load' })
  const done = page.getByRole('button', { name: 'QuickStart (done)' })
  await expect(done).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('button', { name: 'Open domains' })).toHaveCount(0)
  await done.press('Enter')
  await expect(page.getByRole('link', { name: 'Plugin on GitHub' })).toBeVisible()
  await page.getByRole('button', { name: 'Create a pairing code' }).click()
  await expect(page).toHaveURL(/\/settings$/)
})
test('without a proven domain every section shows one note and grey start buttons, with one nothing', async ({ page }) => {
  await ownRunner(page)
  let targets = []
  const verified = [{ domain: 'app.example.com', verified_at: 1766000000 }]
  await page.route('**/api/target/list', (route) => route.fulfill({ json: { file: 'tb-uuid.txt', targets } }))
  await page.route('**/api/monitor?*', async (route) => {
    const answer = await (await route.fetch()).json()
    await route.fulfill({ json: { ...answer, checks: [], domains: targets.map((x) => x.domain) } })
  })
  await page.route('**/api/sites?*', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/qa-runs*', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/run/list*', (route) => route.fulfill({ json: { runs: [], jobs: [] } }))
  await page.route('**/api/runner/jobs*', (route) => route.fulfill({ json: { jobs: [] } }))
  await pinEnglish(page)
  const note = page.locator('.sqa-nodomain')
  const start = page.locator('.sqa-area-head').getByRole('button', { name: 'Set up test' })
  const none = page.getByRole('heading', { name: /No run yet/ })
  for (const path of ['qa', 'loadtest', 'security', 'accessibility', 'seo']) {
    targets = []
    await page.goto(BASE + path, { waitUntil: 'load' })
    await expect(note).toHaveText(/Confirm a domain first, then you can start tests/)
    await expect(none).toHaveCount(0)
    // The start button is grey, a click says why and leads to the domains.
    await expect(start).toHaveAttribute('aria-disabled', 'true')
    await start.press('Enter')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.locator('.sqa-toast').getByRole('button', { name: 'Open domains' }).click()
    await expect(page).toHaveURL(BASE + 'domains')
    await expect(page.locator('.sqa-toast')).toHaveCount(0)
    await page.goto(BASE + path, { waitUntil: 'load' })
    await expect(note).toBeVisible()
    // Proven in another tab: seen on return, without a reload.
    targets = verified
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(note).toHaveCount(0)
    await expect(none).toBeVisible()
    await expect(start).not.toHaveAttribute('aria-disabled')
  }
  await start.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  targets = []
  await page.goto(BASE + 'monitoring', { waitUntil: 'load' })
  await expect(note).toHaveText(/then you can monitor it/)
  await note.getByRole('button', { name: 'Open domains' }).click()
  await expect(page).toHaveURL(BASE + 'domains')
  targets = verified
  await page.goto(BASE + 'monitoring', { waitUntil: 'load' })
  await expect(page.getByText('There is no check yet.')).toBeVisible()
  await expect(note).toHaveCount(0)
})

test('addresses: ?lang switches the language and is remembered', async ({ page }) => {
  await page.goto(BASE + 'security?lang=de', { waitUntil: 'load' })
  await expect(page.locator('html')).toHaveAttribute('lang', 'de')
  await expect(page).toHaveURL(BASE + 'security')
  await page.goto(BASE + 'security?lang=en', { waitUntil: 'load' })
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
})

// Mobile navigation: on a phone viewport every target stays reachable — the account
// menu collapses behind the burger, ALL product sections live on the bottom bar (no overflow), and a section's
// sub-items surface as in-content pills.
test('mobile: burger account-menu + bottom bar (all sections) + sub-pills reach every target', async ({ page }) => {
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text())
  })

  await pinEnglish(page)
  await page.setViewportSize({ width: 390, height: 780 })
  await page.goto(BASE, { waitUntil: 'load' })
  await expect(page.getByRole('img', { name: 'TestBalloon', exact: true })).toBeVisible()

  // The burger reveals the account menu (Sign out reachable on a phone), then we close it again.
  await page.getByRole('button', { name: 'Main menu' }).click()
  await expect(page.locator('.sqa-menu-dropdown').getByRole('link', { name: 'Sign out' })).toBeVisible()
  await closeMenu(page)

  // All product sections live directly on the bottom bar — no "More" overflow.
  const bar = page.locator('.sqa-bottomnav')
  await expect(bar.getByRole('button', { name: 'QA' })).toBeVisible()
  await expect(bar.getByRole('button', { name: 'Accessibility' })).toBeVisible()

  // A QA sub-item is reachable via the in-content sub-pills after selecting QA.
  await bar.getByRole('button', { name: 'QA' }).click()
  const sub = page.locator('.sqa-subnav')
  await sub.getByRole('button', { name: 'Example page' }).click()
  await expect(page.getByRole('heading', { name: 'Example page', exact: true })).toBeVisible()

  // Settings is account-level → reached via the burger, not the bar.
  await page.getByRole('button', { name: 'Main menu' }).click()
  await page.locator('.sqa-menu-dropdown').getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByText('No entries')).toBeHidden() // Settings is a page, not a runs list

  expect(errors, errors.join('\n')).toEqual([])
})

test('test library: archive view with restore and final delete', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })
  const sidebar = page.locator('.sqa-sidenav')
  await sidebar.getByRole('button', { name: 'Toggle QA' }).click()
  await sidebar.getByRole('button', { name: 'Example page' }).click()
  await expect(page.getByText('Login flow', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Archive', exact: true }).click()
  const old = page.getByRole('row', { name: /Old flow/ })
  await expect(old.getByRole('button', { name: 'Restore' })).toBeVisible()
  await openRowMenu(old)
  await page.locator('.sqa-action-menu').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.locator('.modal')).toContainText('“Old flow” is deleted for good')
  await page.locator('.modal').getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Back to the tests' }).click()
  await expect(page.getByText('Login flow', { exact: true })).toBeVisible()
})

for (const [address, name] of [
  ['qa/tests', 'Login flow'],
  ['loadtest/tests', ''],
]) {
  test(`saved tests: a test is deleted straight from the list after one question (${address})`, async ({ page }) => {
    await pinEnglish(page)
    const sent = []
    for (const op of ['delete', 'purge'])
      await page.route(`**/api/spec/${op}`, (route) => {
        sent.push(op)
        return route.fulfill({ json: { status: 'ok' } })
      })
    await page.goto(BASE + address, { waitUntil: 'load' })
    const row = savedCard(page).locator('tbody tr').filter({ hasText: name }).first()
    const choose = async (label) => {
      await openRowMenu(row)
      await page.locator('.sqa-action-menu').getByRole('button', { name: label, exact: true }).click()
    }
    await choose('Delete')
    await expect(page.getByRole('dialog', { name: /^Delete/ })).toContainText('The runs and results of this test stay')
    // By keyboard: Tab stays in the window, Escape closes it and the focus is back in the list.
    const inside = () => page.evaluate(() => document.querySelector('.modal').contains(document.activeElement))
    for (const key of ['Shift+Tab', 'Tab', 'Tab', 'Tab', 'Tab']) {
      await page.keyboard.press(key)
      expect(await inside()).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(page.locator('.modal')).toHaveCount(0)
    expect(await row.evaluate((el) => el.contains(document.activeElement))).toBe(true)
    await choose('Rename')
    await expect(page.locator('.modal input')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.locator('.modal')).toHaveCount(0)
    expect(await row.evaluate((el) => el.contains(document.activeElement))).toBe(true)
    await choose('Delete')
    await page.locator('.modal').getByRole('button', { name: 'Cancel' }).click()
    expect(sent).toEqual([])
    await choose('Delete')
    await page.locator('.modal').getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(page.getByText(/” is deleted\./)).toBeVisible()
    await choose('Move to archive')
    await expect(page.getByText(/” is now in the archive\./)).toBeVisible()
    expect(sent).toEqual(['purge', 'delete'])
  })
}

// Keyboard: the account menu is a focus-trapped dropdown — opening it moves focus
// inside, Escape closes it AND restores focus to the burger so keyboard users are never stranded.
test('keyboard: Escape closes the account menu and restores focus to the burger', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })

  const burger = page.getByRole('button', { name: 'Main menu' })
  await burger.click()
  const menu = page.locator('.sqa-menu-dropdown')
  await expect(menu).toBeVisible()
  // Focus landed on the first item inside the dropdown (not left on the burger).
  const focusInMenu = await page.evaluate(() => !!document.activeElement.closest('.sqa-menu-dropdown'))
  expect(focusInMenu).toBe(true)

  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(burger).toBeFocused()
})

// Keyboard a11y: the desktop sidebar tree is fully operable without a mouse — a collapsed group expands from
// its caret via Enter, Tab reaches the revealed child, and Enter activates it.
test('sidebar: every section closes and opens again, also the one of the open page', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })
  const groups = page.locator('.sqa-sidenav-group', { has: page.locator('.sqa-sidenav-caret') })
  await expect(groups.first()).toBeVisible()
  const areas = await groups.evaluateAll((all) => all.map((g) => g.dataset.area))
  expect(areas).toEqual(expect.arrayContaining(['smoke', 'load', 'security', 'accessibility', 'lighthouse']))
  const overview = page.locator('.sqa-sidenav').getByRole('button', { name: 'Overview' })
  for (const area of areas) {
    const group = page.locator(`.sqa-sidenav-group[data-area="${area}"]`)
    const label = group.locator('.sqa-sidenav-label')
    const caret = group.locator('.sqa-sidenav-caret')
    const children = group.locator('.sqa-sidenav-child')
    await test.step(area, async () => {
      // From another page.
      await caret.click()
      await expect(children.first()).toBeVisible()
      await caret.click()
      await expect(children).toHaveCount(0)
      // On the start page of the section.
      await label.click()
      await expect(caret).toHaveAttribute('aria-expanded', 'true')
      await caret.click()
      await expect(caret).toHaveAttribute('aria-expanded', 'false')
      await expect(children).toHaveCount(0)
      await expect(label).toHaveAttribute('aria-current', 'page')
      // On a sub-page: closed, the section itself is marked.
      await caret.click()
      await children.last().click()
      await expect(children.last()).toHaveAttribute('aria-current', 'page')
      await caret.click()
      await expect(children).toHaveCount(0)
      await expect(label).toHaveAttribute('aria-current', 'true')
      // Coming back opens it again.
      await overview.click()
      await expect(children).toHaveCount(0)
      await label.click()
      await expect(children.first()).toBeVisible()
      await overview.click()
    })
  }
})

test('keyboard: the sidebar tree expands and reaches a sub-item without a mouse', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })
  const sidebar = page.locator('.sqa-sidenav')

  // QA starts collapsed (Overview is the active section) — expand it from the caret with the keyboard.
  const caret = sidebar.getByRole('button', { name: 'Toggle QA' })
  await caret.focus()
  await expect(caret).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(sidebar.getByRole('button', { name: 'Example page' })).toBeVisible()

  // Tab reaches the newly revealed children, Enter opens one.
  await page.keyboard.press('Tab')
  await expect(sidebar.getByRole('button', { name: 'Tests', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(sidebar.getByRole('button', { name: 'Example page' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Example page', exact: true })).toBeVisible()
})

// Data-bearing views: the serve.py stub returns canned runs/findings/screenshots on the
// Accessibility product view, so these cover the rendered Runs list + Trend chart, the run-detail Findings
// table + Screenshot gallery, and the multi-run Compare panel. A run's suite='accessibility' satisfies both the FINDING + VISUAL gates.
async function openAccessibility(page) {
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })
  await page.locator('.sqa-sidenav').getByRole('button', { name: 'Accessibility', exact: true }).click()
}

test('accessibility: verdict, first barrier and runs list render with data', async ({ page }) => {
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text())
  })

  await openAccessibility(page)

  // The last run as a tile above one list of runs, without its result and without anything about comparisons.
  const last = page.getByRole('region', { name: 'Last run' })
  await expect(last).toContainText('Act now')
  await expect(last).toContainText('before that: Act now')
  await expect(page.locator('.sqa-run-row')).toHaveCount(2)
  await expect(page.locator('.sqa-verdict')).toHaveCount(0)
  await expect(page.locator('.sqa-run-list').getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Compare/ })).toHaveCount(0)
  await expect(page.getByText('No entries')).toBeHidden()
  await last.getByRole('button', { name: 'Open result' }).click()
  await expect(page).toHaveURL(BASE + 'accessibility/runs/run-aaa')
  // One severe barrier is enough for "Act now"; it is explained in plain words.
  const result = page.locator('.sqa-result')
  await expect(page.locator('.sqa-biglight')).toHaveAttribute('data-state', 'down')
  await expect(result.locator('.sqa-finding').first()).toContainText('Buttons without a name')
  await expect(result.locator('.sqa-history')).toBeVisible()

  expect(errors, errors.join('\n')).toEqual([])
})

test('accessibility: a run opens its findings table + screenshot gallery', async ({ page }) => {
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text())
  })

  await openAccessibility(page)
  // Open the newest run's detail (sorted time-desc → run-aaa first).
  await page
    .locator('.sqa-run-row')
    .getByRole('button', { name: /^Open details/ })
    .first()
    .click()

  // Run-detail header + the findings register: a high-severity axe finding shows by default (low/info are
  // collapsed), so its title must be visible without toggling.
  await expect(page.getByText(/Run detail/)).toBeVisible()
  await expect(page.getByText('Buttons must have discernible text', { exact: true })).toBeVisible()

  // The screenshot gallery mounts under "Screens": its Grid/Sitemap toggle + a loaded image tile.
  await expect(page.getByRole('heading', { name: 'Screens' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Grid' })).toBeVisible()
  const tile = page.locator('img[alt*="app.example.com"]').first()
  await tile.scrollIntoViewIfNeeded() // lazy-loaded
  await expect(tile).toBeVisible()

  expect(errors, errors.join('\n')).toEqual([])
  await page.setViewportSize({ width: 360, height: 740 })
  const grid = await page.locator('.sqa-shots').boundingBox()
  for (const tile of await page.locator('.sqa-shots > *').all()) {
    const box = await tile.boundingBox()
    expect(box.x + box.width, 'a picture ends where its card ends').toBeLessThanOrEqual(grid.x + grid.width + 1)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

// Gallery, sitemap and note editor follow the chosen language, including titles and screen reader names.
test('screenshots: gallery, sitemap and editor are fully German', async ({ page }) => {
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  const labels = (root) =>
    root.evaluate((el) =>
      [el, ...el.querySelectorAll('*')]
        .flatMap((n) => [
          n.getAttribute('title'),
          n.getAttribute('aria-label'),
          n.getAttribute('placeholder'),
          ...[...n.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent),
        ])
        .filter(Boolean)
        .join(' | '),
    )
  const english =
    /\b(Show|Hide|Hidden|Edit|Save|Close|Undo|Clear|Note|Notes|Zoom in|zoom in|Fit|fit view|Previous|Next|Rows|of|Only|With|Grid|Sitemap|Annotate|Add|Bold|Later|Earlier)\b/

  await page.addInitScript(() => window.localStorage.setItem('sqa.lang', 'de'))
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  const gallery = page
    .locator('div', { has: page.getByRole('button', { name: 'Raster', exact: true }) })
    .last()
    .locator('xpath=../..')
  await gallery.getByRole('button', { name: 'Info' }).first().click()
  await expect(gallery.getByText('erste Aufnahme, noch kein Vergleich')).toBeVisible()
  await expect(gallery.getByText('1–2 von 2')).toBeVisible()
  expect(await labels(gallery)).not.toMatch(english)

  await gallery.getByRole('button', { name: 'Seitenplan', exact: true }).click()
  await gallery.getByRole('button', { name: 'Verkleinern' }).click()
  await gallery.getByRole('button', { name: 'Alles anzeigen' }).click()
  expect(await labels(gallery)).not.toMatch(english)
  await gallery.getByRole('button', { name: 'Raster', exact: true }).click()

  await gallery.getByRole('button', { name: 'Notiz oder Markierung hinzufügen' }).first().click()
  const editor = page.locator('.position-fixed', { has: page.locator('#pm-edit') })
  await editor.getByRole('button', { name: 'Symbol' }).click()
  await editor
    .locator('svg')
    .first()
    .click({ position: { x: 60, y: 60 } })
  await expect(editor.getByRole('button', { name: 'Speichern*' })).toBeVisible()
  expect(await labels(editor)).not.toMatch(english)
  let asked = ''
  page.once('dialog', (d) => {
    asked = d.message()
    d.accept()
  })
  await editor.getByRole('button', { name: 'Schließen' }).click()
  await expect(editor).toBeHidden()
  expect(asked).toContain('Ungespeicherte Änderungen')
  expect(errors, errors.join('\n')).toEqual([])
})

// Opens the choice of runs for a new comparison.
async function pickRuns(page) {
  await openAccessibility(page)
  await page.locator('.sqa-sidenav').getByRole('button', { name: 'Comparisons' }).click()
  await page.getByRole('button', { name: 'New comparison' }).click()
  await expect(page).toHaveURL(/\/accessibility\/compare\/new$/)
}

test('runs: waiting and failed tests stand in the same list, a hidden run does not come back', async ({ page }) => {
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  const now = Math.floor(Date.now() / 1000)
  const tasks = [
    { task_uuid: 'w-1', kind: 'accessibility', status: 'running', created: now },
    { task_uuid: 'w-2', kind: 'security', status: 'queued', created: now },
    { task_uuid: 'f-1', kind: 'accessibility', status: 'failed', created: now - 60, safe_error: 'The page did not answer.' },
    { task_uuid: 'h-1', kind: 'accessibility', status: 'failed', created: now - 120 },
  ]
  await page.route('**/api/run/list', (r) => r.fulfill({ json: { runs: tasks } }))
  await page.route('**/api/run/cancel', (r) => {
    tasks[0].status = 'cancelled'
    return r.fulfill({ json: { status: 'cancelled' } })
  })
  await page.route('**/api/qa-runs?*include_hidden=1*', async (r) => {
    const rows = await (await r.fetch()).json()
    return r.fulfill({ json: [...rows, { ...rows[0], id: 99, run_uuid: 'h-1', hidden: true }] })
  })
  await openAccessibility(page)
  const rows = page.locator('.sqa-run-row')
  await expect(rows).toHaveCount(4)
  await expect(rows.nth(0)).toContainText('Running')
  await expect(rows.nth(1)).toContainText('The page did not answer.')
  await expect(rows.nth(1).getByRole('button')).toHaveCount(2) // to open it and the menu to delete it
  await rows.nth(0).getByRole('button', { name: 'Stop' }).click()
  await expect(rows.nth(0)).toContainText('Stopped') // stopped, not gone, and without a reason
  await expect(rows).toHaveCount(4)
  expect(errors).toEqual([])
})

test('live log: open in the list of runs while a test runs, and closed once somebody closed it', async ({ page }) => {
  const now = Math.floor(Date.now() / 1000)
  await page.route('**/api/run/list', (r) =>
    r.fulfill({ json: { runs: [{ task_uuid: 'w-1', kind: 'accessibility', status: 'running', created: now - 200 }] } }),
  )
  const steps = [
    { n: 1, at: now - 190, step: 'login', role: 'trainer' },
    { n: 2, at: now - 180, step: 'page', page: '/course/view.php?id=4', role: 'trainer', i: 1, of: 12 },
    { n: 3, at: now - 150, step: 'closed', page: '/course/view.php?id=4', role: 'guest' },
    { n: 4, at: now - 150, step: 'from-the-future' },
  ]
  const asked = []
  await page.route('**/api/run/steps?*', (r) => {
    const after = Number(new URL(r.request().url()).searchParams.get('after'))
    asked.push(after)
    const more = asked.length > 1 ? [{ n: 5, at: now - 130, step: 'page', page: '/my/', role: 'student', i: 2, of: 12 }] : []
    return r.fulfill({
      json: {
        status: 'running',
        started: now - 195,
        finished: null,
        now: Math.floor(Date.now() / 1000),
        steps: [...steps, ...more].filter((s) => s.n > after),
      },
    })
  })
  await openAccessibility(page)
  const log = page.getByRole('region', { name: 'Live log' })
  await expect(log.getByRole('listitem')).toHaveCount(4) // with its start
  await expect(log.getByRole('listitem').first()).toContainText('Page is not accessible here · /course/view.php?id=4 · Guest')
  await expect(log).toContainText('Test running for 3:1')
  await expect(log.getByRole('listitem').first()).toContainText('Checking page · 2 of 12 · /my/ · Student · for 2:1')
  expect(asked[1]).toBe(4)
  await page.setViewportSize({ width: 390, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page
    .locator('.sqa-run-row')
    .first()
    .getByRole('button', { name: /^Close live log/ })
    .click()
  await expect(log).toHaveCount(0)
  await page.waitForResponse('**/api/run/list') // the next look at the running tests does not open it again
  await expect(log).toHaveCount(0)
})

test('the list of runs shows the light of the result, and failed only for a run without one', async ({ page }) => {
  await pinEnglish(page)
  const run = (id, more) => ({
    id,
    run_uuid: 'run-l' + id,
    suite: 'accessibility',
    status: 'failed',
    target: 'https://app.example.com/',
    created_at: `2026-12-2${id}T14:23:00Z`,
    duration_ms: 4000,
    passed: 40,
    failed: 1,
    skipped: 0,
    origin: 'manual',
    hidden: false,
    kpis: { severity_counts: { high: 1 } },
    deciding: [{ tool: 'axe', severity: 'high', name: '', reference: '', url: null }],
    ...more,
  })
  const medium = [{ tool: 'axe', severity: 'medium', name: '', reference: '', url: null }]
  const list = [
    run(4, {}),
    run(3, { status: 'passed', failed: 0, deciding: medium }),
    run(2, { status: 'passed', failed: 0, deciding: null }),
    run(1, { passed: 0, failed: 0, kpis: {}, deciding: null }),
  ]
  await page.route('**/api/qa-runs?*', (r) => r.fulfill({ json: list }))
  await openAccessibility(page)
  const first = page.locator('.sqa-run-row td:first-child')
  await expect(first).toHaveText(['Act now', 'Could be better', 'Good', 'Failed'])
})

test('a stopped test opens later: why it ended and its log', async ({ page }) => {
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  const at = Date.UTC(2026, 11, 29, 11, 30) / 1000
  const wait = (n, zone, state) => ({ n, at: at + 10 * n, step: 'wait', zone, state, need: 1, ready: state === 'ready' ? 1 : 0 })
  const logs = {
    's-1': {
      status: 'failed',
      kind: 'accessibility',
      error_code: 'stalled',
      target: 'https://app.example.com/',
      created: at,
      started: at + 5,
      finished: at + 95,
      steps: [
        { n: 1, at: at + 6, step: 'login', role: 'trainer' },
        { n: 2, at: at + 20, step: 'page', page: '/my/', role: 'trainer', i: 1, of: 12 },
      ],
    },
    's-2': {
      status: 'cancelled',
      kind: 'performance',
      error_code: 'cancelled',
      target: 'https://app.example.com',
      name: 'Checkout',
      created: at,
      started: null,
      finished: at + 600,
      steps: [wait(1, 'nbg1', 'start'), wait(2, 'nbg1', 'ready'), wait(3, 'ash', 'away')],
    },
  }
  await page.route('**/api/run/list', (r) =>
    r.fulfill({
      json: { runs: Object.entries(logs).map(([id, l]) => ({ task_uuid: id, kind: l.kind, status: l.status, created: at, error_code: l.error_code })) },
    }),
  )
  await page.route('**/api/compare?*', (r) => r.fulfill({ json: { runs: [] } }))
  await page.route('**/api/run/steps?*', (r) => {
    const log = logs[new URL(r.request().url()).searchParams.get('run')]
    return log ? r.fulfill({ json: { now: at + 9000, ...log } }) : r.fulfill({ status: 404, json: { error: 'not_found' } })
  })
  await page.route('**/api/load/live?*', (r) =>
    r.fulfill({
      json: {
        run_uuid: 's-2',
        status: 'cancelled',
        error_code: 'cancelled',
        target: 'app.example.com',
        samples: [],
        params: { threads: 20, duration: 60, zones: ['nbg1', 'ash'] },
      },
    }),
  )
  await openAccessibility(page)
  await page.locator('.sqa-run-row', { hasText: 'The runner stopped responding' }).click()
  await expect(page).toHaveURL(/\/accessibility\/runs\/s-1$/)
  const ended = page.locator('[data-part="ended"]')
  const lines = page.getByRole('region', { name: 'Live log' }).getByRole('listitem')
  await expect(ended.getByRole('heading')).toHaveText('app.example.com')
  await expect(ended).toContainText('The runner stopped responding')
  await expect(ended).not.toContainText('https://') // the start page is not named a second time
  await expect(lines).toHaveCount(5)
  await expect(lines.nth(1)).toContainText(/\d\d:30:20.*Checking page · 1 of 12 · \/my\/ · Trainer/)
  await page.getByRole('button', { name: 'All runs' }).click()
  await expect(page).toHaveURL(/\/accessibility$/)
  // By its address, from another section, and never begun: a load test shows what it waited for.
  await page.goto(BASE + 'qa/runs/s-2', { waitUntil: 'load' })
  await expect(page).toHaveURL(/\/loadtest\/runs\/s-2$/)
  await expect(ended).toContainText('Stopped before the test started.')
  await expect(lines).toHaveCount(5)
  await expect(ended).toContainText('Load test · Checkout')
  await expect(lines.first()).toContainText('Test stopped')
  await expect(lines.nth(1)).toContainText('Ashburn, USA (Hetzner)')
  await expect(page.getByText('Trainer')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.goto(BASE + 'accessibility/runs/gone', { waitUntil: 'load' })
  await expect(page.getByText('This run does not exist')).toBeVisible()
  expect(errors).toEqual([])
})

// A saved test on a site: the details stand below the result, so the magnifier has to lead there.
test('QA: the magnifier leads to the details, missing screenshots are explained', async ({ page }) => {
  await pinEnglish(page)
  const run = (n, capture, pictures) => ({
    id: n,
    run_uuid: `run-c${n}`,
    suite: 'custom',
    status: 'passed',
    target: 'https://app.example.com/',
    created_at: `2026-12-2${n}T14:23:00Z`,
    duration_ms: 4000,
    passed: 1,
    failed: 0,
    skipped: 0,
    origin: 'manual',
    hidden: false,
    kpis: pictures ? { pictures } : null,
    capture,
  })
  const runs = [run(8, 'false'), run(7, null), run(6, null, { taken: 48, opened: 1, gated: 2, ended: 'limit', most: 50 })]
  runs.push({ ...run(5, null), suite: 'scope', kpis: { crawl: { truncated: false } } })
  await page.route('**/api/qa-runs?*', (r) => r.fulfill({ json: runs }))
  await page.route('**/api/findings?*', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/screenshots?*', (r) => r.fulfill({ json: [] }))
  await page.goto(BASE + 'qa')
  const rows = page.locator('.sqa-run-row:not([data-part=waiting])')
  await rows
    .nth(0)
    .getByRole('button', { name: /^Open details/ })
    .click()
  const details = page.locator('.sqa-run-detail')
  await expect(details.getByRole('heading', { name: /Run detail/ })).toBeVisible()
  await expect(details.getByText('Screenshots are switched off for this test.')).toHaveCount(1)
  await page.getByRole('button', { name: 'All runs' }).click()
  await expect(details).toHaveCount(0)
  await expect(page).toHaveURL(BASE + 'qa')
  await rows
    .nth(1)
    .getByRole('button', { name: /^Open details/ })
    .click()
  await expect(details.getByText('No screenshots captured for this run.')).toHaveCount(1)
  await page.getByRole('button', { name: 'All runs' }).click()
  await rows
    .nth(2)
    .getByRole('button', { name: /^Open details/ })
    .click()
  await expect(
    details.getByText('This test photographs at most 50 pages, your website has more. 2 pages have no screenshot because they ask to sign in.'),
  ).toHaveCount(1)
  await page.getByRole('button', { name: 'All runs' }).click()
  await rows
    .nth(3)
    .getByRole('button', { name: /^Open details/ })
    .click()
  await expect(details.getByText('This test follows links and takes no pictures. The test “All pages” takes them.')).toHaveCount(1)
})

test('QA: a run that followed links to missing pages is yellow, and nothing says that it failed', async ({ page }) => {
  await pinEnglish(page)
  const run = {
    id: 9,
    run_uuid: 'run-c9',
    suite: 'scope',
    status: 'passed',
    target: 'https://app.example.com/',
    created_at: '2026-12-29T14:23:00Z',
    duration_ms: 4000,
    passed: 40,
    failed: 0,
    skipped: 0,
    origin: 'manual',
    hidden: false,
    kpis: { crawl: { truncated: false } },
  }
  const missing = {
    id: 1,
    tool: 'playwright',
    severity: 'medium',
    name: 'Page answers with 404',
    url: '/gone',
    reference: '/forum',
    detail: 'Linked from /forum',
  }
  await page.route('**/api/qa-runs?*', (r) => r.fulfill({ json: [run] }))
  await page.route('**/api/findings?*', (r) => r.fulfill({ json: [missing] }))
  await page.route('**/api/screenshots?*', (r) => r.fulfill({ json: [] }))
  await page.goto(BASE + 'qa')
  const last = page.locator('.sqa-last')
  await expect(last.getByRole('heading', { name: 'Not every linked page opens' })).toBeVisible()
  await expect(last).toContainText('Linked pages do not open')
  await expect(last).not.toContainText('Failed')
  await expect(page.getByText('Everything works')).toHaveCount(0)
  await page.getByRole('button', { name: /^Open details/ }).click()
  await expect(page.locator('.sqa-finding').getByText('/forum')).toBeVisible()
})

test('accessibility: a run that saw only the sign-in page says so', async ({ page }) => {
  await page.route('**/api/qa-runs?*', async (route) => {
    const response = await route.fetch()
    const runs = (await response.json()).map((r) => ({ ...r, kpis: { ...r.kpis, login_only: true } }))
    await route.fulfill({ response, json: runs })
  })
  await openAccessibility(page)
  await page
    .getByRole('button', { name: /^Open details/ })
    .first()
    .click()
  const top = page.locator('.sqa-result-top')
  await expect(top).toContainText('Only the sign-in page was checked')
  await expect(top).toContainText('store a test account')
})

test('accessibility: without screenshots there is no empty card', async ({ page }) => {
  await page.route('**/api/screenshots?*', (r) => r.fulfill({ json: [] }))
  await openAccessibility(page)
  await page
    .locator('.sqa-run-row')
    .getByRole('button', { name: /^Open details/ })
    .first()
    .click()
  await expect(page.getByText('Buttons must have discernible text', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Screens' })).toHaveCount(0)
})

test('saved tests: screenshots are on and can be switched off per test', async ({ page }) => {
  await pinEnglish(page)
  let on = true
  const sent = []
  await page.route('**/api/spec/list', (r) =>
    r.fulfill({
      json: {
        specs: [
          {
            uuid: 's1',
            name: 'Login flow',
            kind: 'recorded',
            target: 'app.example.com',
            created: 1766000000,
            lastrun: 0,
            default_identities: [],
            screenshots: on,
          },
        ],
      },
    }),
  )
  await page.route('**/api/spec/update', (r) => {
    sent.push(r.request().postDataJSON())
    on = sent.at(-1).screenshots
    return r.fulfill({ json: { status: 'ok' } })
  })
  await page.goto(BASE + 'qa/tests')
  const card = savedCard(page)
  const toggle = card.getByRole('button', { name: 'Take screenshots' })
  await openRowMenu(card.locator('tbody tr').first())
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await toggle.click()
  await expect(card.getByText('“Login flow” no longer takes screenshots.')).toBeVisible()
  expect(sent).toEqual([{ spec_uuid: 's1', screenshots: false }])
  await openRowMenu(card.locator('tbody tr').first())
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
})

test('comparison: own page, saved, evaluated by the AI and found again', async ({ page }) => {
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  const sent = []
  let stored = null
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    const config = await response.json()
    await route.fulfill({ response, json: { ...config, ai: true, plugins: [{ name: 'tb_example', module: '/plugins/tb_example/index.js', pages: [] }] } })
  })
  await page.route('**/plugins/tb_example/index.js', (r) =>
    r.fulfill({
      contentType: 'application/javascript',
      body: `export function register(ui) {
    ui.slot('compare-ai', ({ again, disabled, evaluate }) => ui.React.createElement('button', { type: 'button', disabled,
      onClick: () => evaluate((uuid) => ui.api.post('/api/ai/compare', { uuid, lang: 'en' }).then((r) => r.eval)) }, again ? 'Evaluate again' : 'Evaluate with AI'))
  }`,
    }),
  )
  const runs = Object.fromEntries((await (await page.request.get(BASE + 'api/compare')).json()).runs.map((r) => [r.run_uuid, r]))
  const at = '2026-12-26T12:00:00+00:00'
  await page.route('**/api/compare/save', (r) => {
    const form = r.request().postDataJSON()
    sent.push(form)
    stored = {
      uuid: 'c-1',
      section: form.section,
      name: form.name,
      run_uuids: form.runs,
      hidden: false,
      created_at: at,
      updated_at: at,
      evals: stored ? stored.evals : [],
    }
    return r.fulfill({ json: { status: 'ok', uuid: 'c-1' } })
  })
  await page.route('**/api/compare/saved?*', (r) => r.fulfill({ json: { compare: stored, runs } }))
  await page.route('**/api/compare/list?*', (r) =>
    r.fulfill({
      json: {
        runs,
        compares: stored && stored.section === new URL(r.request().url()).searchParams.get('section') ? [{ ...stored, evals: stored.evals.length }] : [],
      },
    }),
  )
  await page.route('**/api/ai/compare', (r) => {
    sent.push(r.request().postDataJSON())
    stored.evals = [
      { id: 10 + stored.evals.length, verdict: 'ok', summary_md: 'Fewer problems, text ' + stored.evals.length, model: 'm1', created_at: at },
      ...stored.evals,
    ]
    return r.fulfill({ json: { status: 'ok', verdict: 'ok', eval: stored.evals[0].id } })
  })

  await pickRuns(page)
  const checks = page.getByRole('checkbox', { name: /Select for compare/ })
  await checks.nth(0).check()
  const bar = page.getByRole('region', { name: 'Compare' })
  await expect(bar.getByRole('button', { name: 'Compare' })).toBeDisabled()
  await checks.nth(1).check()
  await expect(bar.getByText('2 runs selected')).toBeVisible()
  await bar.getByRole('button', { name: 'Compare' }).click()

  const view = page.locator('.sqa-compare')
  await expect(page).toHaveURL(/\/accessibility\/compare\/new$/)
  await expect(view.getByRole('row', { name: /Critical/ })).toBeVisible()
  const glance = view.locator('[data-part="overview"]')
  await expect(glance.locator('.sqa-biglight')).toHaveCount(2)
  await expect(glance.getByText(/Findings: \d+ fixed, \d+ new/)).toBeVisible()
  await expect(view.getByRole('listitem').filter({ hasText: 'Baseline' })).toContainText('29 September 2026')
  await expect(view.getByRole('heading', { name: 'Screenshots' })).toBeVisible()
  await view.getByRole('button', { name: 'Back to the selection' }).click()
  await expect(page).toHaveURL(/\/accessibility\/compare\/new$/)
  await expect(bar.getByText('2 runs selected')).toBeVisible()

  await bar.getByRole('button', { name: 'Compare' }).click()
  await page.reload() // the history entry keeps the runs
  await view.getByLabel('Name of the comparison').fill('After the update')
  await view.getByRole('button', { name: 'Evaluate with AI' }).click()
  await expect(view.getByText('Fewer problems, text 0')).toBeVisible()
  await expect(view.getByText('Saved', { exact: true })).toBeVisible()
  expect(sent[0]).toEqual({ uuid: '', section: 'accessibility', name: 'After the update', runs: ['run-bbb', 'run-aaa'] })
  expect(sent.at(-1)).toEqual({ uuid: 'c-1', lang: 'en' })
  await view.getByRole('button', { name: 'Evaluate again' }).click()
  await expect(view.getByText('Fewer problems, text 1')).toBeVisible()
  await view.getByLabel('Version of the AI evaluation').selectOption('10')
  await expect(view.getByText('Fewer problems, text 0')).toBeVisible()
  await expect(page).toHaveURL(/\/accessibility\/compare\/c-1$/)

  await page.locator('.sqa-sidenav').getByRole('button', { name: 'Comparisons' }).click()
  await expect(page).toHaveURL(/\/accessibility\/compare$/)
  const entry = page.getByRole('row', { name: /After the update.*AI evaluation \(2\)/ })
  await entry.getByRole('button', { name: 'Open comparison — After the update' }).click()
  await expect(page).toHaveURL(/\/accessibility\/compare\/c-1$/)
  await expect(view.getByText('Fewer problems, text 1')).toBeVisible()
  await view.getByRole('button', { name: 'All comparisons' }).click()
  await expect(page).toHaveURL(/\/accessibility\/compare$/)
  expect(errors).toEqual([])
})

test('comparison: without the Enterprise feature there is no AI evaluation', async ({ page }) => {
  await pickRuns(page)
  await page
    .getByRole('button', { name: /Compare with the previous run/ })
    .first()
    .click()
  const view = page.locator('.sqa-compare')
  await expect(view.getByRole('button', { name: 'Save' })).toBeEnabled()
  await expect(view.getByText('AI evaluation')).toHaveCount(0)
})

test('comparison: a run without screenshots is named, its pages are not reported as removed', async ({ page }) => {
  await page.route('**/api/screenshots/compare?*', async (route) => {
    const data = await (await route.fetch()).json()
    await route.fulfill({ json: { ...data, groups: data.groups.map((g) => ({ ...g, status: 'removed', shots: [g.shots[0], null] })) } })
  })
  await pickRuns(page)
  await page
    .getByRole('button', { name: /Compare with the previous run/ })
    .first()
    .click()
  const view = page.locator('.sqa-compare')
  await expect(view.getByText(/^No screenshots for run B/)).toBeVisible()
  await expect(view.getByText('removed')).toHaveCount(0)
  await expect(view.getByRole('button', { name: 'Side by side' })).toHaveCount(0)
})

// Language switch: flipping EN → DE re-labels the chrome live. The switch now lives in the burger menu.
test('language switch relabels the UI', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })
  const sidebar = page.locator('.sqa-sidenav')
  await expect(sidebar.getByRole('button', { name: 'Overview' })).toBeVisible()
  await page.getByRole('button', { name: 'Main menu' }).click()
  expect((await page.getByLabel('Language').locator('option').allTextContents()).sort()).toEqual(['Deutsch', 'English'])
  await page.getByLabel('Language').selectOption('de')
  await expect(sidebar.getByRole('button', { name: 'Übersicht' })).toBeVisible() // Overview → DE
  await expect(page.locator('.sqa-menu-dropdown').getByRole('link', { name: 'Abmelden' })).toBeVisible() // Sign out → DE
})

// /api/config of an installation without plugins.
async function ownRunner(page) {
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        managed: false,
        auth: 'local',
        control: false,
        target_domain: '',
        edition: 'os',
        features: [],
        version: 'v9.9.9',
        password_url: '/password',
        account_email: 'admin@example.com',
      },
    })
  })
}

async function openMenuItem(page, name) {
  await page.getByRole('button', { name: 'Main menu' }).click()
  await page.locator('.sqa-menu-dropdown').getByRole('button', { name, exact: true }).click()
}

test('every tool has its own settings page, general settings keep the rest', async ({ page }) => {
  await pinEnglish(page)
  let sent
  await page.route('**/api/sqa-config/write', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'ok' } })
  })
  await page.goto(BASE + 'security', { waitUntil: 'load' })
  const sidebar = page.locator('.sqa-sidenav')
  await sidebar.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page).toHaveURL(/\/security\/settings$/)
  await page.locator('.sqa-content input[type="text"]').first().fill('/shop')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved ✓')).toBeVisible()
  expect([sent.kind, sent.config.target_path]).toEqual(['security', '/shop'])
  for (const tool of ['security', 'accessibility']) {
    // no run of theirs signs in
    await page.goto(BASE + tool + '/settings', { waitUntil: 'load' })
    await expect(page.getByText('Only publicly accessible pages are checked.')).toBeVisible()
    await expect(page.locator('.sqa-content input[type="password"]')).toHaveCount(0)
  }
  await page.goto(BASE + 'qa/settings', { waitUntil: 'load' })
  await expect(page.getByRole('button', { name: 'Gallery: parameter dimensions' })).toBeVisible()
  await openMenuItem(page, 'General settings')
  await expect(page.getByRole('button', { name: 'Test accounts' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Domain', exact: true })).toHaveCount(0)
  await expect(page.locator('.sqa-content').getByRole('button', { name: 'Security' })).toHaveCount(0)
})

test('own runner: settings only where the local runner uses them', async ({ page }) => {
  await ownRunner(page)
  await pinEnglish(page)
  await page.goto(BASE + 'accessibility/settings', { waitUntil: 'load' })
  await expect(page.getByText('Applies to new runs on the local runner.')).toBeVisible()
  await expect(page.locator('.sqa-content input')).toHaveCount(0)
  await expect(page.locator('.sqa-content select')).toHaveCount(1)
  await page.goto(BASE + 'security/settings', { waitUntil: 'load' })
  await expect(page.getByLabel('Your instruction')).toBeVisible()
  await expect(page.locator('.sqa-content input, .sqa-content select')).toHaveCount(0)
  await openMenuItem(page, 'General settings')
  await expect(page.getByRole('button', { name: 'Test accounts' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Domain', exact: true })).toHaveCount(0)
})

test('test accounts: an account belongs to one website, an older one without it asks for it', async ({ page }) => {
  await ownRunner(page)
  await pinEnglish(page)
  const sets = [{ label: 'teacher', username: 'tea', target_app: 'moodle', has_password: true, domain: '' }]
  await page.route('**/api/sqa-cred/list', (route) => route.fulfill({ json: { sets, sites: ['app.example.com', 'shop.example.com'], limit: null } }))
  await page.route('**/api/sqa-cred/write', (route) => route.fulfill({ json: { status: 'invalid', errors: { password: 'required' } } }))
  await page.goto(BASE + 'settings', { waitUntil: 'load' })
  const accounts = page.getByRole('region', { name: 'Test accounts' })
  await accounts.getByRole('button', { name: 'Test accounts' }).click()
  await expect(accounts.getByRole('row', { name: /teacher/ })).toContainText('Website missing')
  const site = accounts.getByLabel('Website', { exact: true })
  await expect(site).toHaveValue('') // two websites: nothing is guessed
  await site.fill('shop.example.com')
  await accounts.getByLabel('Label', { exact: true }).fill('buyer')
  await accounts.getByLabel('Username', { exact: true }).fill('b')
  const sent = page.waitForRequest('**/api/sqa-cred/write')
  await accounts.getByRole('button', { name: 'Save', exact: true }).click()
  expect((await sent).postDataJSON()).toMatchObject({ label: 'buyer', domain: 'shop.example.com' })
  await expect(accounts.getByText('Required')).toBeVisible()
})

test('own runner: a saved test runs with several accounts where the edition stores them', async ({ page }) => {
  await ownRunner(page)
  await pinEnglish(page)
  const row = savedCard(page).getByRole('row', { name: /Login flow/ })
  const menu = page.locator('.sqa-action-menu')
  await page.goto(BASE + 'qa/tests', { waitUntil: 'networkidle' })
  await openRowMenu(row)
  await expect(menu.getByRole('button', { name: 'Rename' })).toBeVisible()
  await expect(menu.getByRole('button', { name: 'Identities' })).toHaveCount(0) // one account in the open source edition
  await page.route('**/api/sqa-cred/list', (route) =>
    route.fulfill({
      json: {
        sets: [
          { label: 'teacher', username: 'tea', domain: 'app.example.com' },
          { label: 'other', username: 'oth', domain: 'shop.example.com' },
        ],
        limit: null,
      },
    }),
  )
  let sent
  await page.route('**/api/spec/update', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'ok' } })
  })
  await page.reload({ waitUntil: 'networkidle' })
  await openRowMenu(row)
  await menu.getByRole('button', { name: 'Identities' }).click()
  const warning = page.getByText(/^Neither Moodle nor WordPress is chosen as target app for teacher/)
  await expect(warning).toHaveCount(0)
  await expect(page.getByLabel(/oth · shop/)).toHaveCount(0) // an account of another website
  await page.getByLabel(/teacher/).check()
  await expect(warning).toBeVisible()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/Identities saved/)).toBeVisible()
  expect(sent.identities).toEqual(expect.arrayContaining(['cred:teacher']))
})

test('own runner: domains have their own page, the runner page shows the jobs only', async ({ page }) => {
  await ownRunner(page)
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })
  await openMenuItem(page, 'Domains')
  await expect(page).toHaveURL(/\/domains$/)
  const row = page.getByRole('region', { name: 'app.example.com' })
  await expect(row.getByText('Verified', { exact: true })).toBeVisible()
  await expect(row.getByText('proof-value-in-the-list')).toHaveCount(0) // a proven one keeps it in its menu
  await openRowMenu(row)
  await page.getByRole('button', { name: 'Show proof' }).click()
  await expect(row.getByText('proof-value-in-the-list')).toBeVisible()
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await row.getByRole('button', { name: 'Copy the proof for app.example.com' }).click()
  await expect(row.getByText('Copied')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('proof-value-in-the-list')
  await page.getByRole('button', { name: 'Add domain' }).click()
  await page.getByLabel('Domain', { exact: true }).fill('new.example.com')
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  const fresh = page.getByRole('region', { name: 'new.example.com' })
  await expect(fresh).toContainText('Not verified')
  await expect(fresh).toContainText('No test starts here until you prove')
  await expect(fresh.getByText('https://new.example.com/tb-uuid.txt')).toBeVisible()
  await expect(fresh.getByRole('link', { name: 'Download the file' })).toHaveAttribute('download', 'tb-uuid.txt')
  await expect(fresh.getByRole('button', { name: /^Pages/ })).toHaveCount(0)
  await openRowMenu(row)
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.getByText(/Results, tests and settings are kept/)).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await openMenuItem(page, 'Runner')
  await expect(page.getByRole('cell', { name: 'running' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(1)
  const card = page.getByRole('region', { name: 'Runner status' })
  await expect(card.getByRole('heading', { name: 'Local runner' })).toBeVisible()
  await expect(card.getByText('Connected', { exact: true })).toBeVisible()
  await expect(card.getByText('1 / 1')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start run' })).toHaveCount(0)
  await expect(page.locator('h2', { hasText: 'Domains' })).toHaveCount(0)
})

test('status page: every service with its state and the values it reports', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })
  await openMenuItem(page, 'Status')
  await expect(page).toHaveURL(/\/status$/)
  const dashboard = page.getByRole('region', { name: 'Dashboard', exact: true })
  await expect(dashboard.getByText('Running', { exact: true })).toBeVisible()
  await expect(dashboard.getByText('90 MB of 512 MB')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Database (PostgreSQL)' }).getByText('4 of 100')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Runner', exact: true }).getByText('Not responding')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Web server (Caddy)' }).getByText('Unreachable')).toBeVisible()
  await expect(page.getByText('20 GB of 80 GB')).toBeVisible()
})

// A plugin that keeps the domains elsewhere (ui.control).
async function controlPlugin(page) {
  await page.route('**/plugins/fake_control/index.js', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `
    export const register = (ui) => ui.control({
      Domains: ({ targets }) => ui.React.createElement('p', null, 'Other domains: ' + targets.map((d) => d.domain).join(', ')),
      domain: async () => 'app.example.com', proof: () => ui.api.post('/api/sqa-ownership/verify', {}),
      hints: { runs: { en: 'Runs start elsewhere.' } } })`,
    }),
  )
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    await route.fulfill({
      response,
      json: { ...json, managed: true, runner: true, plugins: [...json.plugins, { name: 'fake_control', module: '/plugins/fake_control/index.js', pages: [] }] },
    })
  })
}

test('with a control: the runner page shows status and jobs only, the domains page comes from its plugin', async ({ page }) => {
  await pinEnglish(page)
  await controlPlugin(page)
  await page.goto(BASE, { waitUntil: 'load' })
  await openMenuItem(page, 'Runner')
  await expect(page.getByRole('region', { name: 'Runner status' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Jobs' })).toBeVisible()
  await expect(page.getByText('Runs start elsewhere.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start run' })).toHaveCount(0)
  await expect(page.getByLabel('Type')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Saved tests' })).toHaveCount(0)
  await page.route('**/api/sqa-targets', (route) =>
    route.fulfill({
      json: {
        status: 'ok',
        targets: [
          { uuid: 't1', domain: 'app.example.com', label: 'Shop' },
          { uuid: 't2', domain: 'blog.example.com', label: 'Blog' },
        ],
      },
    }),
  )
  await page.reload({ waitUntil: 'load' })
  await openMenuItem(page, 'Domains')
  await expect(page).toHaveURL(/\/domains$/)
  await expect(page.getByText('Other domains: app.example.com, blog.example.com')).toBeVisible()
})

test('load test: values are chosen at the start and shown with the results', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: true } })
  })
  await page.route('**/api/sqa-config/read', (route) =>
    route.fulfill({
      json:
        route.request().postDataJSON().kind === 'performance'
          ? { config: { threads: 10, rampup: 10, duration: 60 }, meta: {} }
          : { config: { target_domain: 'app.example.com' }, meta: {} },
    }),
  )
  await page.route('**/api/load/zones', (route) =>
    route.fulfill({
      json: {
        zones: [
          { zone: 'nbg1', ready: true },
          { zone: 'ash', ready: false, on_demand: true },
        ],
      },
    }),
  )
  let sent
  await page.route('**/api/run/start', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'queued', task_uuid: 'l9', kind: 'performance' } })
  })
  await page.route('**/api/run/status', (route) => route.fulfill({ json: { task_status: 'queued', terminal: false, ok: false } }))
  await page.goto(BASE + 'loadtest', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Set up test' }).click()
  const dialog = page.getByRole('dialog')
  const start = dialog.getByRole('button', { name: 'Start load test' })
  const next = dialog.getByRole('button', { name: 'Next' })
  await expect(dialog.getByLabel('Virtual users (')).toHaveValue('10')
  await dialog.locator('.sqa-field-label', { hasText: 'Virtual users (' }).getByRole('button', { name: 'Help' }).click()
  await expect(page.locator('.sqa-help-text:popover-open')).toContainText('at the same time')
  await page.keyboard.press('Escape') // closes the help, not the dialog
  await expect(page.locator('.sqa-help-text:popover-open')).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Virtual users (').fill('501')
  await expect(next).toBeDisabled()
  await dialog.getByLabel('Virtual users (').fill('25')
  await expect(dialog.getByText('Not possible here: 60 seconds. Selected: 5 minutes.')).toBeVisible() // saved as 60 seconds
  await expect(dialog.getByLabel('Duration').getByRole('option').first()).toHaveText('5')
  await dialog.getByLabel('Duration').selectOption('10')
  await expect(dialog.getByText('Not possible here')).toHaveCount(0)
  const chosen = dialog.getByRole('complementary', { name: 'Your load test' })
  await expect(chosen).toContainText('Choose in the next step')
  await expect(chosen).not.toContainText('Hetzner')
  await next.click()
  const zone = (name) => dialog.getByRole('checkbox', { name })
  await expect(zone('Nuremberg')).toBeChecked()
  await expect(chosen).toContainText('Nuremberg (Hetzner)')
  await expect(dialog.getByText('usually after about 12 minutes').first()).toBeVisible()
  await zone(/Nuremberg/).uncheck()
  await expect(next).toBeDisabled()
  await dialog.getByRole('button', { name: 'World', exact: true }).click()
  await dialog.locator('.sqa-zonemap-zone[data-zone="ash"]').click() // the map chooses as well
  await expect(zone('Ashburn, USA (Hetzner)')).toBeChecked()
  await expect(chosen).toContainText('Ashburn, USA (Hetzner)')
  await expect(dialog.getByText('usually after about 12 minutes').first()).toBeVisible()
  await next.click()
  await expect(dialog.getByText('25 VU, 10 minutes, ramp-up 10 seconds')).toBeVisible()
  await expect(dialog.getByText('usually about 2 minutes, at no cost')).toBeVisible()
  await expect(start).toBeDisabled() // not confirmed yet
  await dialog.getByRole('button', { name: 'Test', exact: true }).click() // back to a step, the values stay
  await expect(dialog.getByLabel('Duration')).toHaveValue('10')
  await toStart(dialog)
  await dialog.getByRole('checkbox', { name: /^I own this website/ }).check()
  await start.click()
  await expect(page.getByText('Load test queued.')).toBeVisible()
  expect(sent).toEqual({ kind: 'performance', run: '', load: { threads: 25, rampup: 10, duration: 600, zones: ['ash'], path: '/' }, confirm: true })
  // The result of the failed run.
  await page
    .locator('.sqa-run-row', { hasText: '20' })
    .getByRole('button', { name: /^Open details/ })
    .first()
    .click()
  await expect(page.getByText('Failed: the error rate is above 5%.')).toBeVisible()
  await expect(page.getByText('Values of this run')).toBeVisible()
  await expect(page.getByText('1,234')).toBeVisible()
  const steps = page.locator('[data-part="load-steps"]')
  await expect(steps.getByRole('row')).toHaveCount(6) // five a page
  await expect(steps.getByRole('row').nth(1)).toContainText('Step 1')
  await expect(steps.getByRole('link')).toHaveCount(1) // only a step with a page to open
  await expect(steps.getByRole('link', { name: 'Open the page in a new tab: Step 1' })).toHaveAttribute('href', 'https://app.example.com/course/view.php?id=2')
  await steps.getByRole('button', { name: 'Average' }).click()
  await steps.getByRole('button', { name: 'Average' }).click()
  await expect(steps.getByRole('row').nth(1)).toContainText('Step 7')
})

test('load test: a recorded load test is listed and started', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: true, target_domain: 'app.example.com' } })
  })
  await page.route('**/api/sqa-config/read', (route) => route.fulfill({ json: { config: { threads: 10, rampup: 10, duration: 60 }, meta: {} } }))
  await page.route('**/api/load/zones', (route) =>
    route.fulfill({
      json: {
        zones: [
          { zone: 'nbg1', ready: true },
          { zone: 'ash', ready: false, on_demand: true },
        ],
      },
    }),
  )
  await page.route('**/api/spec/list', (route) =>
    route.fulfill({
      json: {
        specs:
          route.request().postDataJSON().kind === 'load'
            ? [
                { uuid: 'r1', name: 'Checkout', kind: 'load', target: 'app.example.com', lastrun: 0, default_identities: [] },
                { uuid: 'r2', name: 'Old shop', kind: 'load', target: 'old.example.com', lastrun: 0, default_identities: [] },
              ]
            : [],
      },
    }),
  )
  let sent
  await page.route('**/api/run/start', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'queued', task_uuid: 'l9', kind: 'performance' } })
  })
  await page.route('**/api/run/status', (route) => route.fulfill({ json: { task_status: 'queued', terminal: false, ok: false } }))
  await page.goto(BASE + 'loadtest/tests', { waitUntil: 'load' })
  const row = (name) => page.getByRole('row', { name })
  await expect(row('Checkout')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Paste code' })).toHaveCount(0)
  await expect(page.getByText('1 more for other websites')).toBeVisible()
  await page.getByRole('button', { name: 'Show all' }).click()
  await expect(row('Old shop').getByRole('button', { name: 'Run' })).toBeDisabled()
  await row('Checkout').getByRole('button', { name: 'Run' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('What is tested?')).toHaveValue('r1')
  await expect(dialog.getByRole('option', { name: 'Old shop' })).toHaveCount(0)
  await toStart(dialog)
  await dialog.getByRole('checkbox', { name: /^I own this website/ }).check()
  await dialog.getByRole('button', { name: 'Start load test' }).click()
  await expect(page.getByText('Load test queued.')).toBeVisible()
  expect(sent.load).toEqual({ threads: 10, rampup: 10, duration: 300, zones: ['nbg1'], plan: 'r1' })
})

test('own runner: a JMeter plan is uploaded, checked and started in our zones', async ({ page }) => {
  await ownRunner(page)
  await pinEnglish(page)
  const specs = []
  const uploads = []
  let sent
  await page.route('**/api/load/zones', (route) =>
    route.fulfill({
      json: {
        zones: [
          { zone: 'nbg1', ready: true, plans: true },
          { zone: 'ash', ready: true, plans: true },
        ],
      },
    }),
  )
  await page.route('**/api/spec/list', (route) => route.fulfill({ json: { specs: route.request().postDataJSON().kind === 'load' ? specs : [] } }))
  await page.route('**/api/spec/plan', (route) => {
    uploads.push(route.request().postDataJSON())
    if (uploads.length === 1) return route.fulfill({ json: { status: 'rejected', reason: 'unsupported', names: ['<b>Login script</b>'] } })
    specs.push({ uuid: 'p1', name: 'Moodle course', kind: 'jmx', target: 'app.example.com', lastrun: 0, default_identities: [] })
    return route.fulfill({
      json: { status: 'ok', spec_uuid: 'p1', target: 'app.example.com', notes: [{ code: 'left_out', name: 'View Results Tree', type: 'ResultCollector' }] },
    })
  })
  await page.route('**/api/run/start', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'queued', task_uuid: 'c1', kind: 'performance' } })
  })
  await page.route('**/api/run/status', (route) => route.fulfill({ json: { task_status: 'running', terminal: false, ok: false } }))
  await page.goto(BASE + 'loadtest/tests', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Add test' }).click()
  await page.getByRole('button', { name: 'Upload a JMeter plan' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'Upload', exact: true })).toBeDisabled()
  await dialog.getByLabel('Plan (.jmx) and its CSV files').setInputFiles([
    { name: 'users.csv', mimeType: 'text/csv', buffer: Buffer.from('anna,pw') },
    { name: 'Moodle course.jmx', mimeType: 'text/xml', buffer: Buffer.from('<jmeterTestPlan/>') },
  ])
  await dialog.getByRole('button', { name: 'Upload', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('<b>Login script</b>') // shown as text
  await dialog.getByRole('button', { name: 'Upload', exact: true }).click()
  await expect(dialog.getByText('The plan is saved and runs against app.example.com.')).toBeVisible()
  await expect(dialog.getByText('View Results Tree')).toBeVisible()
  expect(uploads[1]).toEqual({ name: 'Moodle course', jmx: '<jmeterTestPlan/>', files: [{ name: 'users.csv', text: 'anna,pw' }] })
  await dialog.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('row', { name: 'Moodle course' }).getByRole('button', { name: 'Run' }).click()
  await expect(dialog.getByLabel('What is tested?')).toHaveValue('p1')
  await expect(dialog.getByText('Choose in the next step')).toBeVisible()
  await dialog.getByRole('button', { name: 'Next' }).click()
  await dialog.getByLabel('USA').check()
  await expect(dialog.getByText('Choose in the next step')).toHaveCount(0)
  await toStart(dialog)
  await dialog.getByRole('checkbox', { name: /^I own this website/ }).check()
  await dialog.getByRole('button', { name: 'Start load test' }).click()
  await expect
    .poll(() => sent)
    .toEqual({
      kind: 'performance',
      target_url: 'https://app.example.com/',
      load: { threads: 5, rampup: 10, duration: 300, zones: ['nbg1', 'ash'], plan: 'p1' },
      confirm: true,
    })
})

test('own runner: a section starts its run on the local runner', async ({ page }) => {
  await ownRunner(page)
  let sent
  await page.route('**/api/run/start', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'queued', task_uuid: 'r9', kind: 'accessibility' } })
  })
  await page.route('**/api/run/status', (route) => route.fulfill({ json: { task_status: 'running', terminal: false, ok: false } }))
  await pinEnglish(page)
  await page.goto(BASE + 'accessibility', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Set up test' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Target: app.example.com')
  await expect(dialog.getByLabel('Domain')).toHaveCount(0) // the website is chosen on the page
  await expect(dialog.getByLabel('Path')).toHaveValue('/')
  await expect(dialog.getByText('credit')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Start run' }).click()
  await expect(page.getByText('Accessibility queued.')).toBeVisible()
  expect(sent).toEqual({ kind: 'accessibility', target_url: 'https://app.example.com/' })
})

test('own runner: a small load test with fixed limits, live curves, a map once the places are set', async ({ page }) => {
  await ownRunner(page)
  await pinEnglish(page)
  const places = []
  const placeOf = (of) =>
    places
      .filter((p) => p.of === of)
      .map((p) => p.place)
      .pop() || null
  let sent
  await page.route('**/api/run/start', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'queued', task_uuid: 'own-1', kind: 'performance' } })
  })
  await page.route('**/api/run/status', (route) => route.fulfill({ json: { task_status: 'running', terminal: false, ok: false } }))
  await page.route('**/api/run/list', (route) =>
    route.fulfill({ json: { runs: sent ? [{ task_uuid: 'own-1', kind: 'performance', status: 'running', created: 1766000000 }] : [] } }),
  )
  await page.route('**/api/load/live?*', (route) =>
    route.fulfill({
      json: {
        run_uuid: 'own-1',
        status: 'running',
        error_code: '',
        cancelling: false,
        target: 'app.example.com',
        place: placeOf('site'),
        runner_place: placeOf('runner'),
        params: { threads: 8, rampup: 10, duration: 60, zones: ['local'], path: '/', plan: '' },
        samples: [2, 4, 6].map((t) => ({
          zone: 'local',
          t,
          span_ms: 2000,
          users: 8,
          requests: 20,
          errors: 0,
          avg_ms: 100 + t,
          connect_ms: 6,
          codes: { '2xx': 20 },
        })),
      },
    }),
  )
  await page.goto(BASE + 'loadtest', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Set up test' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('credit')).toHaveCount(0)
  await dialog.getByLabel('Virtual users (VU), 3 to 100').fill('101')
  await expect(dialog.getByRole('button', { name: 'Next' })).toBeDisabled()
  await dialog.getByLabel('Virtual users (VU), 3 to 100').fill('8')
  await toStart(dialog)
  await dialog.getByRole('checkbox', { name: /^I own this website/ }).check()
  await dialog.getByRole('button', { name: 'Start load test' }).click()
  await expect.poll(() => sent).toEqual({ kind: 'performance', target_url: 'https://app.example.com/', load: { threads: 8, duration: 60 }, confirm: true })
  const live = page.getByRole('region', { name: 'Live view' })
  await expect(live.getByRole('img', { name: 'Response time: Own runner latest 106 ms, highest 106 ms' })).toBeVisible({ timeout: 10_000 }) // the queue is asked every 6 s
  await expect(live.locator('canvas')).toHaveCount(4)
  await expect(live.getByRole('img', { name: /World map/ })).toHaveCount(0)
  await expect(live.getByText(/zones/i)).toHaveCount(0)

  // Both places are asked one after the other; the map then shows the one way.
  await page.route('**/api/load/place', (route) => {
    places.push(route.request().postDataJSON())
    return route.fulfill({ json: { status: 'ok' } })
  })
  await live.getByRole('button', { name: 'Set the locations for the world map' }).click()
  await live.getByRole('searchbox', { name: /Where is your runner/ }).fill('berl')
  await live.getByRole('button', { name: 'Berlin (DE)' }).click()
  await live.getByRole('searchbox', { name: /Where is your website/ }).fill('singap')
  await live.getByRole('button', { name: /^Singapore/ }).click()
  await expect(live.getByRole('img', { name: 'Map with your runner and your website. Your runner: Berlin. 8 VU' })).toBeVisible()
  await expect(live.getByText('Your site, location set by you: Singapore')).toBeVisible()
  await expect(live.locator('.sqa-map-arc')).toHaveCount(1)
  expect(places.map((p) => [p.run, p.of])).toEqual([
    ['own-1', 'runner'],
    ['own-1', 'site'],
  ])
  await live.getByRole('button', { name: 'Change the location of your runner' }).click()
  await live.getByRole('button', { name: 'Remove the location' }).click()
  await expect(live.locator('.sqa-map-arc')).toHaveCount(0)
  await expect(live.getByRole('button', { name: 'Set the location of your runner' })).toBeVisible()
})

test('own runner: a run without domain proof opens the proof on the domains page', async ({ page }) => {
  await ownRunner(page)
  let sent
  await page.route('**/api/run/start', (route) => {
    sent = route.request().postDataJSON().target_url
    return route.fulfill({ json: { status: 'rejected', reason: 'ownership_unverified' } })
  })
  await pinEnglish(page)
  await page.goto(BASE + 'seo', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Set up test' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Start run' }).click()
  await expect(page).toHaveURL(/\/domains$/)
  await expect(page.getByRole('alert')).toContainText('is not proven yet')
  expect(sent).toBe('https://app.example.com/')
  await expect(page.getByText('proof-value-shown-in-the-smoke-test')).toBeVisible()
})

test('own runner: the overview starts the whole suite', async ({ page }) => {
  await ownRunner(page)
  let sent
  await page.route('**/api/run-set/start', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({
      json: { status: 'queued', app_type: '', tasks: [{ kind: 'security' }, { kind: 'accessibility' }, { kind: 'lighthouse' }], skipped: [] },
    })
  })
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Run full suite' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Start run' }).click()
  await expect(page.getByText('3 checks queued.')).toBeVisible()
  expect(sent).toEqual({ target_url: 'https://app.example.com/' })
})

test('own runner: a saved test runs from the QA section', async ({ page }) => {
  await ownRunner(page)
  await page.route('**/api/spec/list', (route) =>
    route.fulfill({ json: { specs: [{ uuid: 's1', name: 'Login', kind: 'imported', target: 'shop.example.com', lastrun: 0, default_identities: [] }] } }),
  )
  let sent
  await page.route('**/api/run/start', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'queued', task_uuid: 'r9', kind: 'qa' } })
  })
  await page.route('**/api/run/status', (route) => route.fulfill({ json: { task_status: 'failed', terminal: true, ok: false, error_code: 'timeout' } }))
  await pinEnglish(page)
  await websites(page, 'shop.example.com')
  await page.route('**/api/target/list', (route) =>
    route.fulfill({ json: { file: 'tb-uuid.txt', targets: [{ domain: 'shop.example.com', verified_at: 1766000000 }] } }),
  )
  await page.goto(BASE + 'qa/tests', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Run — Login' }).click()
  await expect(page.getByRole('dialog').getByLabel('Saved test')).toHaveValue('s1')
  await page.getByRole('dialog').getByRole('button', { name: 'Start run' }).click()
  await expect(page.getByText('Time limit reached.')).toBeVisible()
  expect(sent).toEqual({ kind: 'qa', target_url: 'https://shop.example.com/', spec_uuid: 's1' })
})

test('own runner: the start dialog offers only tests of the chosen website', async ({ page }) => {
  await ownRunner(page)
  const spec = (uuid, name, target) => ({ uuid, name, kind: 'recorded', target, address: '', lastrun: 0, default_identities: [] })
  await page.route('**/api/spec/list', (route) =>
    route.fulfill({ json: { specs: [spec('s1', 'Cart', 'shop.example.com'), spec('s2', 'Login', 'app.example.com')] } }),
  )
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: [] } }))
  await page.route('**/api/target/list', (route) =>
    route.fulfill({ json: { targets: ['app', 'shop', 'www'].map((d) => ({ domain: d + '.example.com', verified_at: 1766000000 })) } }),
  )
  await pinEnglish(page)
  await websites(page, 'shop.example.com', 'app.example.com', 'www.example.com')
  await page.goto(BASE + 'qa', { waitUntil: 'load' })
  const startOn = async (site) => {
    if (site) {
      await page.keyboard.press('Escape')
      await page.locator('.sqa-site-button').click()
      await page.getByRole('option', { name: site }).click()
    }
    await page.getByRole('button', { name: 'Set up test' }).click()
  }
  await startOn()
  const dialog = page.getByRole('dialog')
  const choice = dialog.getByLabel('Saved test', { exact: true })
  await expect(choice.locator('option')).toHaveText(['', 'Cart'])
  await expect(choice).toHaveValue('s1')
  await expect(dialog).toContainText('1 more for other websites')
  await startOn('app.example.com')
  await expect(choice.locator('option')).toHaveText(['', 'Login'])
  await expect(choice).toHaveValue('s2')
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/tests-of-site.png` })
  await startOn('www.example.com')
  await expect(dialog).toContainText('There is no saved test for www.example.com yet.')
  await expect(dialog.getByRole('button', { name: 'Choose template' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Start run' })).toHaveCount(0)
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/no-test-of-site.png` })
})

test('own runner: a recorded test starts at its own address, any other one on the chosen website', async ({ page }) => {
  await ownRunner(page)
  const spec = (uuid, name, address) => ({ uuid, name, kind: 'recorded', target: '', address, lastrun: 0, default_identities: [] })
  await page.route('**/api/spec/list', (route) =>
    route.fulfill({ json: { specs: [spec('s1', 'Cart', 'https://shop.example.com/cart'), spec('s2', 'Relative', '')] } }),
  )
  await page.route('**/api/target/list', (route) =>
    route.fulfill({ json: { targets: ['app', 'shop', 'www'].map((d) => ({ domain: d + '.example.com', verified_at: 1766000000 })) } }),
  )
  await page.route('**/api/qa-runs*', (route) =>
    route.fulfill({
      json: [
        {
          id: 1,
          run_uuid: 'r1',
          suite: 'e2e',
          status: 'passed',
          target: 'https://www.example.com/',
          created_at: '2026-12-28T08:00:00Z',
          duration_ms: 1000,
          passed: 1,
          failed: 0,
          skipped: 0,
          origin: 'manual',
          hidden: false,
          kpis: {},
        },
      ],
    }),
  )
  const sent = []
  await page.route('**/api/run/start', (route) => {
    sent.push(route.request().postDataJSON())
    return route.fulfill({ json: { status: 'rejected', reason: 'duplicate' } })
  })
  await pinEnglish(page)
  await websites(page, 'www.example.com', 'shop.example.com')
  await page.goto(BASE + 'qa/tests', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Show all' }).click()
  await expect(savedCard(page).getByRole('row', { name: /Cart/ })).toContainText('shop.example.com')
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Run — Cart' }).click()
  await expect(dialog).toContainText('Target: shop.example.com')
  await expect(dialog.getByLabel('Path')).toHaveValue('/cart')
  await dialog.getByRole('button', { name: 'Start run' }).click()
  // Without an address of its own a test starts at the site in view, here that of the newest run.
  await page.getByRole('button', { name: 'Run — Relative' }).click()
  await expect(dialog).toContainText('Target: www.example.com')
  await dialog.getByLabel('Path').fill('login')
  await dialog.getByRole('button', { name: 'Start run' }).click()
  await expect
    .poll(() => sent.map((s) => [s.spec_uuid, s.target_url]))
    .toEqual([
      ['s1', 'https://shop.example.com/cart'],
      ['s2', 'https://www.example.com/login'],
    ])
})

test('a started run of another site is not hidden by the chosen website', async ({ page }) => {
  await ownRunner(page)
  await page.route('**/api/target/list', (route) =>
    route.fulfill({ json: { targets: ['app', 'www'].map((d) => ({ domain: d + '.example.com', verified_at: 1766000000 })) } }),
  )
  await page.route('**/api/spec/list', (route) =>
    route.fulfill({
      json: { specs: [{ uuid: 's1', name: 'Cart', kind: 'recorded', target: '', address: 'https://app.example.com/', lastrun: 0, default_identities: [] }] },
    }),
  )
  const asked = []
  await page.route('**/api/qa-runs*', (route) => {
    asked.push(new URL(route.request().url()).searchParams.get('target') || '')
    return route.fulfill({
      json: [
        {
          id: 1,
          run_uuid: 'r1',
          suite: 'e2e',
          status: 'passed',
          target: 'https://www.example.com/',
          created_at: '2026-12-28T08:00:00Z',
          duration_ms: 1000,
          passed: 1,
          failed: 0,
          skipped: 0,
          origin: 'manual',
          hidden: false,
          kpis: {},
        },
      ],
    })
  })
  let answer = { status: 'rejected', reason: 'duplicate' }
  await page.route('**/api/run/start', (route) => route.fulfill({ json: answer }))
  await page.route('**/api/run/status', (route) => route.fulfill({ json: { task_status: 'running', terminal: false, ok: false } }))
  await pinEnglish(page)
  await websites(page, 'www.example.com', 'app.example.com')
  await page.goto(BASE + 'qa/tests', { waitUntil: 'load' })
  const filter = page.locator('.sqa-site-button strong')
  await expect(filter).toHaveText('www.example.com')
  const start = async () => {
    await page.getByRole('button', { name: 'Run — Cart' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Start run' }).click()
  }
  await page.getByRole('button', { name: 'Show all' }).click()
  await start()
  await expect(page.locator('.sqa-toast--error')).toBeVisible()
  await expect(filter).toHaveText('www.example.com') // nothing started
  answer = { status: 'queued', task_uuid: 'r9', kind: 'qa' }
  await start()
  await expect(filter).toHaveText('app.example.com')
  await expect.poll(() => asked.at(-1)).toBe('app.example.com')
})

test('saved tests: a new test shows at once and the list stays while it is read again', async ({ page }) => {
  await ownRunner(page)
  const specs = [{ uuid: 's1', name: 'Login', kind: 'imported', target: '', address: '', lastrun: 0, default_identities: [] }]
  let release
  const slow = new Promise((resolve) => {
    release = resolve
  })
  await page.route('**/api/spec/list', (route) => route.fulfill({ json: { specs } }))
  await page.route('**/api/spec/import', async (route) => {
    await slow
    specs.unshift({ ...specs[0], uuid: 's2', name: 'New one' })
    return route.fulfill({ json: { status: 'ok' } })
  })
  await pinEnglish(page)
  await page.goto(BASE + 'qa/tests', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Add test' }).click()
  await page.getByRole('button', { name: 'Paste code' }).click()
  await page.locator('#st-paste-name').fill('New one')
  await page.getByLabel('Playwright code').fill('// pasted')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const row = savedCard(page).getByRole('row', { name: /New one/ })
  await expect(row).toContainText('Saving…')
  await expect(savedCard(page).getByRole('row', { name: /Login/ })).toBeVisible()
  release()
  await expect(page.getByRole('button', { name: 'Run — New one' })).toBeVisible()
  await expect(row).toHaveCount(1)
})

test('saved tests: the empty list offers paste and upload, read-only accounts see why not', async ({ page }) => {
  await ownRunner(page)
  await page.route('**/api/spec/list', (route) => route.fulfill({ json: { specs: [] } }))
  let sent
  await page.route('**/api/spec/import', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'ok' } })
  })
  await pinEnglish(page)
  await page.goto(BASE + 'qa/tests', { waitUntil: 'load' })
  const body = savedCard(page).locator('.sqa-table-bar')
  const chooser = page.waitForEvent('filechooser')
  await body.getByRole('button', { name: 'Upload file' }).click()
  await (await chooser).setFiles({ name: 'login.spec.ts', mimeType: 'text/plain', buffer: Buffer.from('// uploaded') })
  await expect(page.getByText('“login” is imported.')).toBeVisible()
  expect(sent).toMatchObject({ name: 'login', spec: '// uploaded' })
  await body.getByRole('button', { name: 'Paste code' }).click()
  await page.getByLabel('Playwright code').fill('// pasted')
  await page.locator('#st-paste-name').fill('Pasted')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('“Pasted” is imported.')).toBeVisible()
  expect(sent).toMatchObject({ name: 'Pasted', spec: '// pasted' })

  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: false, auth: 'local', control: false, read_only: true } })
  })
  await page.reload({ waitUntil: 'load' })
  await expect(page.getByText('You can only look here.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Paste code' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add test' })).toHaveCount(0)
})

test('own runner: account shows the local admin, overview has no Moodle cards', async ({ page }) => {
  await ownRunner(page)
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })
  await expect(page.getByText('Runtime used')).toBeVisible()
  await expect(page.getByText('Fires this target')).toHaveCount(0)
  await expect(page.getByText('Runtime budget')).toHaveCount(0)
  await expect(page.locator('.sqa-edition')).toHaveText(/^Open Source \S+/)
  await expect(page.locator('.sqa-footer a[href*="hauber.gmbh"]')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'TestBalloon on GitHub' })).toHaveAttribute('href', /^https:\/\/github\.com\//)
  await expect(page.getByRole('link', { name: 'Sign up for the beta' })).toHaveAttribute('href', 'https://app.testballoon.com/login/signup.php?lang=en')
  await page.getByRole('button', { name: 'Main menu' }).click()
  await page.locator('.sqa-menu-dropdown').getByRole('button', { name: 'Account' }).click()
  await expect(page.getByText('admin@example.com')).toBeVisible()
  await expect(page.locator('main, .sqa-content').getByText('Open Source', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('v9.9.9')).toBeVisible()
  await expect(page.getByText('still being transferred')).toHaveCount(0)
})

test('website menu: it stays inside the page on desktop and phone', async ({ page }) => {
  await pinEnglish(page)
  await websites(page, 'app.example.com', 'a-long-name.of-a-website.example.com')
  for (const width of [1100, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto(BASE, { waitUntil: 'load' })
    await page.getByRole('button', { name: 'Accessibility', exact: true }).locator('visible=true').first().click()
    await page.getByRole('button', { name: /^Website/ }).click()
    const box = await page.locator('.sqa-site-menu').boundingBox()
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
  }
})

test('website: the choice holds for every section, all websites show the address', async ({ page }) => {
  await pinEnglish(page)
  const now = new Date().toISOString()
  await page.route('**/api/sites?*', (route) =>
    route.fulfill({
      json: [
        { site: 'shop.example.com', runs: 1, hidden: 0, last: now },
        { site: 'app.example.com', runs: 2, hidden: 0, last: '2026-09-30T08:00:00Z' },
      ],
    }),
  )
  const asked = []
  await page.route('**/api/qa-runs?*', (route) => {
    asked.push(new URL(route.request().url()).searchParams.get('target') || '')
    return route.fallback()
  })
  await page.goto(BASE + 'accessibility', { waitUntil: 'load' })
  const button = page.getByRole('button', { name: /^Website/ })
  const pick = async (name) => {
    await button.click()
    await page.getByRole('option', { name }).click()
  }
  await pick(/^app\.example\.com/)
  await expect.poll(() => asked.at(-1)).toBe('app.example.com')
  await pick(/^shop\.example\.com/)
  await expect(button).toContainText('shop.example.com')
  await page.locator('.sqa-sidenav').getByRole('button', { name: 'Security', exact: true }).click()
  await expect(button).toContainText('shop.example.com')
  await page.goBack()
  await button.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(button).toContainText('All websites')
  await expect.poll(() => asked.at(-1)).toBe('')
  await expect(page.locator('.sqa-run-row').first()).toContainText('app.example.com')
})

test('reports: a run, the section and the AI evaluations, PDF buttons come from a plugin', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'accessibility/reports', { waitUntil: 'load' })
  await expect(page.getByLabel('One run', { exact: true })).toContainText('30 Sept 2026, 08:00')
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'CSV — One run' }).click()])
  expect(download.suggestedFilename()).toMatch(/\.csv$/)
  await expect(page.getByRole('button', { name: 'Example report compare' })).toBeDisabled() // no saved comparison
  await page.evaluate(() => {
    window.print = () => {
      window.printed = (window.printed || 0) + 1
    }
  })
  await page.getByRole('button', { name: 'Example report run' }).click()
  await expect(page).toHaveURL(BASE + 'accessibility/runs/run-aaa')
  await expect.poll(() => page.evaluate(() => window.printed)).toBe(1)
  await page.goBack()
  await page.getByRole('button', { name: 'Example report section' }).click()
  await expect(page.locator('.sqa-verdict')).toBeVisible()
  await expect(page.locator('.sqa-run-row')).toHaveCount(2)
  await expect.poll(() => page.evaluate(() => window.printed)).toBe(2)
})

test('print: findings are open, screenshots carry number and address, traces stay out', async ({ page }) => {
  await pinEnglish(page)
  const finding = (i) => ({
    id: i,
    name: `Problem ${i}`,
    severity: 'high',
    tool: 'axe',
    rule_id: `rule-${i}`,
    url: `https://app.example.com/p${i}`,
    description: `Why ${i}`,
  })
  await page.route('**/api/findings?*', (r) => r.fulfill({ json: Array.from({ length: 12 }, (_, i) => finding(i + 1)) }))
  await page.route('**/api/traces?*', (r) => r.fulfill({ json: [{ id: 7, label: 'Login' }] }))
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  const items = page.locator('.sqa-finding')
  const open = page.locator('.sqa-finding[open]')
  await expect(page.getByText('Traces:')).toBeVisible()
  await expect(page.locator('.sqa-shot-name').first()).toBeHidden()
  await expect(items).toHaveCount(8)
  await expect(open).toHaveCount(1)
  await page.emulateMedia({ media: 'print' })
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
  await expect(items).toHaveCount(12)
  await expect(open).toHaveCount(12)
  await expect(page.getByText('Traces:')).toBeHidden()
  await expect(page.locator('.sqa-shot-name').first()).toHaveText(/^1\. \S*\//)
  if (process.env.SHOT) await page.pdf({ path: process.env.SHOT + '/print.pdf', format: 'A4' })
  await page.emulateMedia({ media: 'screen' })
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
  await expect(items).toHaveCount(8)
  await expect(open).toHaveCount(1)
})

test('start dialog: the tests of the core and of a plugin in one choice', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: true } })
  })
  await page.goto(BASE + 'qa', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Set up test' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('radio', { name: /^Standard test/ })).toBeChecked()
  await expect(dialog.getByRole('radio', { name: /^Example test/ })).toBeVisible()
  await expect(dialog.getByRole('radio', { name: /^Example elsewhere/ })).toHaveCount(0) // not the website chosen on the page
  await dialog.getByRole('radio', { name: /^Saved test/ }).check()
  await expect(dialog.getByLabel('Which test?')).toHaveValue('s1')
  await dialog.getByRole('radio', { name: /^Example test/ }).check()
  let sent
  await page.route('**/api/example/notes', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'queued', task_uuid: 'x1' } })
  })
  await dialog.getByRole('button', { name: 'Start run' }).click()
  await expect.poll(() => sent).toEqual({ note: 'started' })
})

test('start again: a QA run opens the dialog with its choice, an unknown one with a hint', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: false, auth: 'local', control: false, runner: true } })
  })
  const run = (id, choice) => ({
    id,
    run_uuid: `again-${id}`,
    suite: 'custom',
    status: 'passed',
    target: 'https://app.example.com',
    choice,
    created_at: `2026-09-0${id}T08:00:00Z`,
    duration_ms: 1000,
    passed: 1,
    failed: 0,
    skipped: 0,
    origin: 'manual',
    hidden: false,
    kpis: {},
  })
  await page.route('**/api/qa-runs*', (route) => route.fulfill({ json: [run(3, 'saved:s1'), run(2, 'saved:gone'), run(1, null)] }))
  const sent = []
  await page.route('**/api/run/start', (route) => {
    sent.push(route.request().postDataJSON())
    return route.fulfill({ json: { status: 'rejected', reason: 'runner_unavailable' } })
  })
  await page.goto(BASE + 'qa', { waitUntil: 'load' })
  const again = async (n) => {
    await page
      .locator('.sqa-run-list')
      .getByRole('button', { name: /^More actions/ })
      .nth(n)
      .click()
    await page.getByRole('button', { name: 'Start again' }).click()
  }
  const dialog = page.getByRole('dialog')
  const hint = dialog.getByText('Not everything about the earlier run is still known.')
  await again(0)
  await expect(dialog.getByLabel('Saved test', { exact: true })).toHaveValue('s1')
  await expect(hint).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Start run' }).click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ kind: 'qa', spec_uuid: 's1' })
  await again(1)
  await expect(hint).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Start run' })).toBeDisabled() // the saved test is gone
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/again-hint.png` })
  await page.keyboard.press('Escape')
  await again(2)
  await expect(hint).toBeVisible()
})

test('overview shows the news as plain text with a link', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })
  await expect(page.getByText('New runner')).toBeVisible()
  await expect(page.getByText('Text <b>raw</b>')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Read more' })).toHaveAttribute('href', 'https://docs.testballoon.com/n1')
})

test('QA section: saved tests take pasted Playwright code (OS import)', async ({ page }) => {
  await ownRunner(page)
  await pinEnglish(page)
  await page.goto(BASE + 'qa/tests', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Add test' }).click()
  await page.getByRole('button', { name: 'Paste code' }).click()
  await page.getByLabel('Name').fill('Login')
  await page.getByLabel('Playwright code').fill("import { test } from '@playwright/test'\ntest('x', async ({ page }) => {})")
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('“Login” is imported.')).toBeVisible()
})

test('QA section: a built-in template opens in the editor (OS templates)', async ({ page }) => {
  await ownRunner(page)
  await pinEnglish(page)
  await page.goto(BASE + 'qa/tests', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Add test' }).click()
  await page.getByRole('button', { name: 'Templates' }).click()
  await expect(page.getByText('Ruft die Startseite auf.')).toBeVisible()
  await page.getByRole('button', { name: 'Use', exact: true }).click()
  await expect(page.getByLabel('Name')).toHaveValue('Seite erreichbar')
  await expect(page.getByLabel('Playwright code')).toHaveValue(/@playwright\/test/)
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('“Seite erreichbar” is imported.')).toBeVisible()
})

test('QA section: without saved tests the start dialog leads to the templates (OS)', async ({ page }) => {
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      json: { ...(await response.json()), managed: false, auth: 'local', control: false, runner: true, edition: 'os', plugins: [], features: [] },
    })
  })
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: [] } }))
  await pinEnglish(page)
  await page.route('**/api/spec/list', (route) => route.fulfill({ json: { specs: [] } }))
  await page.goto(BASE + 'qa', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Set up test' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('No saved tests yet. Create one first')
  await expect(dialog.getByRole('button', { name: 'Start', exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Choose template' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(BASE + 'qa/tests')
  await page.getByRole('button', { name: 'Use', exact: true }).click()
  await expect(page.getByLabel('Name')).toHaveValue('Seite erreichbar')
  // Only once: the page opens without the templates the next time.
  await page.goBack()
  await page.goForward()
  await expect(page.getByText('No saved tests yet.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Use', exact: true })).toHaveCount(0)
})

test('QA section: a test saved from a template is chosen at the next start without a reload (OS)', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      json: { ...(await response.json()), managed: false, auth: 'local', control: false, runner: true, edition: 'os', plugins: [], features: [] },
    })
  })
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: [] } }))
  await page.route('**/api/target/list', (route) => route.fulfill({ json: { targets: [{ domain: 'app.example.com', verified_at: '2026-12-01T00:00:00Z' }] } }))
  const saved = []
  await page.route('**/api/spec/list', (route) => route.fulfill({ json: { specs: saved } }))
  await page.route('**/api/spec/import', (route) => {
    saved.unshift({
      uuid: 's' + (saved.length + 1),
      name: route.request().postDataJSON().name,
      kind: 'imported',
      target: '',
      lastrun: 0,
      default_identities: [],
    })
    return route.fulfill({ json: { status: 'ok' } })
  })
  await page.goto(BASE + 'qa', { waitUntil: 'load' })
  const start = page.getByRole('button', { name: 'Set up test' })
  const dialog = page.getByRole('dialog')
  const choice = dialog.getByLabel('Saved test', { exact: true })
  await start.click()
  await dialog.getByRole('button', { name: 'Choose template' }).click()
  await page.getByRole('button', { name: 'Use', exact: true }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Run — Seite erreichbar' })).toBeVisible()
  await start.click()
  await expect(choice).toHaveValue('s1')
  await expect(dialog.getByRole('button', { name: 'Start run' })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Run — Seite erreichbar' }).click()
  await expect(choice).toHaveValue('s1')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  // The newest one of this website comes first, a test of another website is not chosen.
  saved.unshift({ ...saved[0], uuid: 's2', name: 'Newer' })
  saved.unshift({ ...saved[0], uuid: 's3', name: 'Elsewhere', target: 'shop.example.org' })
  await start.click()
  await expect(choice).toHaveValue('s2')
})

test('a finished run shows up in the QA list without a reload', async ({ page }) => {
  let finished = false
  await page.route('**/api/qa-runs*', (route) =>
    route.fulfill({
      json: finished
        ? [
            {
              id: 9,
              run_uuid: 't-1',
              suite: 'smoke',
              status: 'passed',
              target: 'https://app.example.com',
              created_at: '2026-10-01T08:00:00Z',
              duration_ms: 1000,
              passed: 2,
              failed: 0,
              skipped: 0,
              origin: 'manual',
              hidden: false,
              kpis: {},
            },
          ]
        : [],
    }),
  )
  await page.route('**/api/run/list', (route) =>
    route.fulfill({
      json: {
        runs: [{ task_uuid: 't-1', kind: 'qa', status: finished ? 'succeeded' : 'running', created: 1790000000 }],
      },
    }),
  )
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'load' })
  await page.locator('.sqa-sidenav').getByRole('button', { name: 'QA', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible()
  await expect(page.locator('.sqa-run-row')).toHaveCount(1)
  finished = true
  await expect(page.getByRole('button', { name: 'Stop' })).toBeHidden({ timeout: 10000 })
  await expect(page.locator('.sqa-run-list').getByRole('button', { name: 'Open details' }).first()).toBeVisible()
})

test('settings: a reset fills in the defaults, keeps the login and applies on save', async ({ page }) => {
  await pinEnglish(page)
  let sent
  await page.route('**/api/sqa-config/read', (route) =>
    route.fulfill({
      json: {
        meta: { zones: [{ uuid: 'z1', name: 'Zone 1' }], qa_presets: ['generic', 'moodle'] },
        config: {
          preset: 'moodle',
          role: 'admin',
          username: 'tester',
          has_password: true,
          target_path: '/shop',
          schedule: 'daily',
          schedule_time: '04:00',
          crawler_urls: ['https://app.example.com/a'],
        },
      },
    }),
  )
  await page.route('**/api/sqa-config/write', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'ok' } })
  })
  await page.goto(BASE + 'qa/settings', { waitUntil: 'load' })
  const card = page.locator('.sqa-card').filter({ has: page.locator('textarea') })
  await card.getByRole('button', { name: 'Reset to defaults' }).click()
  await expect(card.getByRole('status')).toHaveText('Defaults filled in. They apply once you save. User name and password stay as they are.')
  expect(sent).toBeUndefined()
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(card.getByText('Saved ✓')).toBeVisible()
  const c = sent.config
  expect([c.preset, c.role, c.target_path, c.schedule, c.crawler_urls, c.username, 'password' in c]).toEqual(['generic', '', '/', 'off', [], 'tester', false])
})

test('help behind the question mark opens, stays inside the window and closes with Escape', async ({ page }) => {
  await pinEnglish(page)
  await page.setViewportSize({ width: 390, height: 700 })
  await page.goto(BASE + 'seo/settings', { waitUntil: 'load' })
  await expect(page.getByLabel('Form factor')).toHaveValue('mobile') // the field keeps its own name
  const help = page.locator('.sqa-field-label', { hasText: 'Form factor' }).getByRole('button', { name: 'Help' })
  const bubble = page.getByRole('dialog', { name: 'Help' })
  await expect(help).toHaveAccessibleDescription('Form factor')
  await expect(bubble).toBeHidden()
  await help.click()
  await expect(bubble).toContainText('Mobile assumes a phone')
  await page.keyboard.press('Escape')
  await expect(bubble).toBeHidden()
  await expect(help).toBeFocused()
  for (const button of await page.locator('.sqa-help > button').all()) {
    await button.click()
    const open = page.locator('.sqa-help-text:popover-open')
    await expect(open).toHaveCount(1)
    const box = await open.boundingBox()
    expect(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 700, JSON.stringify(box)).toBe(true)
    await button.click()
    await expect(open).toHaveCount(0)
  }
})

test('settings that cannot be loaded are not editable', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/sqa-config/read', (route) => route.fulfill({ status: 502, json: { error: 'read_failed' } }))
  await page.goto(BASE + 'security/settings', { waitUntil: 'load' })
  await expect(page.getByRole('alert')).toContainText('could not be loaded')
  await expect(page.locator('.sqa-content').getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
})

test('settings come back by themselves after an update of our Moodle', async ({ page }) => {
  await pinEnglish(page)
  const stored = { config: { target_path: '/shop', threads: 30, rampup: 5, duration: 60 }, meta: {} }
  const answers = [{ status: 502, json: { error: 'account_unavailable' } }, { json: { ...stored, offline: true } }, { json: stored }]
  await page.route('**/api/sqa-config/read', (route) => route.fulfill(answers.length > 1 ? answers.shift() : answers[0]))
  await page.goto(BASE + 'loadtest/settings', { waitUntil: 'load' })
  const note = page.getByText('TestBalloon cannot be reached for a moment')
  const path = page.locator('.sqa-content input[type="text"]').first()
  await expect(note).toBeVisible()
  await expect(path).toHaveCount(0)
  await expect(path).toHaveValue('/shop', { timeout: 6000 }) // the values kept here, to look at only
  await expect(path).toBeDisabled()
  await expect(path).toBeEnabled({ timeout: 8000 })
  await expect(note).toHaveCount(0)
})

test('settings are not editable before the stored values are there', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'security', { waitUntil: 'networkidle' })
  // Look at the very first render after the click: input typed there would be overwritten by the loaded values.
  const inputs = await page.evaluate(async () => {
    ;[...document.querySelectorAll('.sqa-sidenav button')].find((b) => b.textContent.trim() === 'Settings').click()
    await Promise.resolve()
    return [window.location.pathname, document.querySelectorAll('.sqa-content .sqa-card input').length]
  })
  expect(inputs).toEqual(['/security/settings', 0])
  await expect(page.locator('.sqa-content input[type="text"]').first()).toBeVisible()
})

test('an expired session leaves the dashboard at once', async ({ page }) => {
  let over = false
  await page.route('**/api/**', (route) => (over ? route.fulfill({ status: 401, json: { error: 'not authenticated' } }) : route.fallback()))
  // 204 keeps the browser on the page, so the test sees what is left of it.
  let left = ''
  await page.route('**/logout?*', (route) => {
    left = route.request().url()
    return route.fulfill({ status: 204 })
  })
  await pinEnglish(page)
  await page.goto(BASE, { waitUntil: 'networkidle' })
  over = true
  await page.locator('.sqa-sidenav').getByRole('button', { name: 'QA', exact: true }).click()
  await expect(page.locator('#root')).toBeEmpty()
  await expect.poll(() => left).toContain('/logout?expired=1&lang=en&return=%2Fqa')
})

test('working in the dashboard renews a local session, an idle page does not', async ({ page }) => {
  await page.clock.install()
  await ownRunner(page)
  let renewals = 0
  await page.route('**/api/session/renew', (route) => {
    renewals += 1
    return route.fulfill({ json: { session_expires_in: 28800 } })
  })
  await pinEnglish(page)
  await page.goto(BASE + 'domains', { waitUntil: 'networkidle' })
  await expect(page.locator('h2', { hasText: 'Domains' })).toBeVisible()
  await page.clock.runFor(11 * 60 * 1000)
  expect(renewals).toBe(0)
  await page.locator('h2', { hasText: 'Domains' }).click()
  await expect.poll(() => renewals).toBe(1)
  await page.locator('h2', { hasText: 'Domains' }).click()
  expect(renewals).toBe(1)
})

test('the dashboard checks its session when the time is up', async ({ page }) => {
  let calls = 0
  await page.route('**/api/config', async (route) => {
    calls += 1
    if (calls > 2) return route.fulfill({ status: 401, json: { error: 'not authenticated' } })
    const res = await route.fetch()
    return route.fulfill({ json: { ...(await res.json()), session_expires_in: 1 } })
  })
  await page.route('**/logout?*', (route) => route.fulfill({ contentType: 'text/html', body: 'login page' }))
  await page.goto(BASE, { waitUntil: 'load' })
  // First check: renewed in another tab, stays. Second check: over.
  await expect(page.getByText('login page')).toBeVisible({ timeout: 10000 })
  expect(calls).toBe(3)
})

test('with a control: a plugin page gets the domain proven there', async ({ page }) => {
  let verified = false
  await page.route('**/api/sqa-ownership/verify', (route) => route.fulfill({ json: { status: 'ok', has_domain: true, verified } }))
  // The dashboard's own list is empty, the control keeps the domain.
  await page.route('**/api/target/list', (route) => route.fulfill({ json: { file: 'tb-uuid.txt', targets: [] } }))
  await pinEnglish(page)
  await controlPlugin(page)
  await page.goto(BASE + 'example', { waitUntil: 'load' })
  await expect(page.getByText('Domain app.example.com, not verified')).toBeVisible()
  await page.getByRole('button', { name: 'Example domains' }).click()
  await expect(page).toHaveURL(/\/domains$/)
  verified = true
  await page.goto(BASE + 'example', { waitUntil: 'load' })
  await expect(page.getByText('Domain app.example.com, verified')).toBeVisible()
})

// One time zone for all times of the dashboard.
test('time zone: automatic at first, a chosen one applies to the run list', async ({ page }) => {
  await pinEnglish(page)
  let timezone = ''
  const config = await (await page.request.get(BASE + 'api/config')).json()
  await page.route('**/api/config', (r) => r.fulfill({ json: { ...config, timezone } }))
  await page.route('**/api/timezone', (r) => {
    timezone = r.request().postDataJSON().timezone
    return r.fulfill({ json: { status: 'ok', timezone } })
  })
  await page.goto(BASE + 'settings', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Time zone' }).click()
  const zone = page.getByLabel('Time zone of the dashboard')
  await expect(zone.locator('option:checked')).toHaveText(/^Automatic \(.+\)$/)
  await zone.selectOption('Asia/Tokyo')
  await expect(page.getByText(/^Current time: \w+day,? \d\d:\d\d \(Asia\/Tokyo\)$/)).toBeVisible()
  await page.locator('form', { has: zone }).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  expect(timezone).toBe('Asia/Tokyo')
  await page.goto(BASE + 'accessibility', { waitUntil: 'load' })
  await expect(page.getByText('17:00').first()).toBeVisible() // 08:00 UTC
})

// One test per week: set up, last appointment, delete. The card is gone when a plugin brings schedules.
test('weekly test and download of all results in the settings', async ({ page }) => {
  await pinEnglish(page)
  const spec = { uuid: 'spec-1', name: 'Sign in' }
  const state = {
    available: true,
    now: 1798624800,
    plan: null,
    domains: ['a.example', 'b.example'],
    specs: [spec],
    kinds: ['set', 'qa', 'security', 'accessibility', 'lighthouse'],
  }
  let sent
  await page.route('**/api/weekly', (r) => r.fulfill({ json: state }))
  await page.route('**/api/weekly/save', (r) => {
    sent = r.request().postDataJSON()
    state.plan = { ...sent, last_run_uuid: '', last_reason: 'ownership_unverified', last_slot: 1798624800 }
    return r.fulfill({ json: { status: 'ok' } })
  })
  await page.route('**/api/weekly/delete', (r) => {
    state.plan = null
    return r.fulfill({ json: { status: 'ok' } })
  })
  await page.goto(BASE + 'settings', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Weekly test' }).click()
  const what = page.getByLabel('What to run')
  await expect(what.locator('option')).toHaveText(['Test everything', 'QA', 'Security', 'Accessibility', 'SEO & Speed'])
  await what.selectOption('qa')
  await page.getByLabel('Saved test', { exact: true }).selectOption('Sign in')
  await page.getByLabel('Day of the week').selectOption('Sunday')
  await page.getByLabel('Time', { exact: true }).fill('04:15')
  const form = page.locator('form', { has: what })
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  expect(sent).toMatchObject({ kind: 'qa', spec_uuid: 'spec-1', domain: 'a.example', day: 7, at: '04:15', enabled: true })
  await expect(page.getByText(/^Last appointment: .+ not started: The domain is not verified/)).toBeVisible()
  const misfit = form.getByText('The saved test belongs to another website.')
  await expect(misfit).toHaveCount(0)
  state.specs = [{ ...spec, site: 'b.example' }] // saved before only fitting tests were offered
  await page.reload({ waitUntil: 'load' })
  await page.getByRole('button', { name: 'Weekly test' }).click()
  await expect(misfit).toBeVisible()
  await form.getByRole('button', { name: 'Delete' }).click()
  await form.getByRole('button', { name: 'Really delete?' }).click()
  await expect(page.getByText('Deleted', { exact: true })).toBeVisible()
  await expect(what).toHaveValue('set')

  await page.getByRole('button', { name: 'Download results' }).click()
  await expect(page.getByRole('link', { name: 'Download JSON file' })).toHaveAttribute('href', '/api/results/download')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  await page.route('**/api/weekly', (r) => r.fulfill({ json: { available: false } }))
  await page.reload({ waitUntil: 'load' })
  await expect(page.getByRole('button', { name: 'Download results' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Weekly test' })).toHaveCount(0)
})

// The form once, then only the switch for usage data, which is off until the user turns it on.
test('registration: form, switch, delete; managed shows only the switch', async ({ page }) => {
  await pinEnglish(page)
  const start = {
    available: true,
    url: 'https://app.example.com',
    managed: false,
    state: '',
    uuid: '',
    form: {},
    move: '',
    usage: false,
    email: 'admin@example.com',
    org_types: ['enterprise', 'school', 'other'],
  }
  let state = { ...start }
  const sent = []
  await page.route('**/api/registration', (r) => r.fulfill({ json: state }))
  await page.route('**/api/registration/*', (r) => {
    const body = r.request().postDataJSON()
    const what = r.request().url().split('/').pop()
    sent.push([what, body])
    if (what === 'save' && !body.country) return r.fulfill({ json: { status: 'invalid', errors: { country: 'required' } } })
    if (what === 'save') state = { ...state, state: 'pending', uuid: '0f8fad5b-d9cb-469f-a165-70867728950e', form: { email: body.email }, usage: body.usage }
    if (what === 'usage') state = { ...state, usage: body.on }
    if (what === 'delete') state = { ...start }
    return r.fulfill({ json: { status: 'ok' } })
  })
  await page.goto(BASE + 'settings', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Registration' }).click()
  await expect(page.getByLabel('Email')).toHaveValue('admin@example.com')
  await expect(page.locator('form').getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', 'https://app.example.com/privacy?lang=en')
  await expect(page.getByRole('checkbox', { name: /anonymous usage data/ })).not.toBeChecked()
  await page.getByLabel('First name').fill('Kim')
  await page.getByLabel('Last name').fill('Muster')
  await page.getByLabel('Organisation', { exact: true }).fill('Example School')
  await page.getByLabel('Type of organisation').selectOption('school')
  await page.getByRole('button', { name: 'Register', exact: true }).click()
  await expect(page.getByText('Please fill this in.')).toHaveCount(1)
  await page.getByLabel('Country').selectOption({ label: 'Germany' })
  await page.getByRole('button', { name: 'Register', exact: true }).click()
  await expect(page.getByText(/confirm the link in the email to admin@example.com/)).toBeVisible()
  expect(sent.at(-1)).toEqual([
    'save',
    {
      email: 'admin@example.com',
      firstname: 'Kim',
      lastname: 'Muster',
      organisation: 'Example School',
      orgtype: 'school',
      country: 'DE',
      move: '',
      usage: false,
      lang: 'en',
    },
  ])
  state = { ...state, state: 'confirmed' }
  await page.reload({ waitUntil: 'load' })
  await page.getByRole('button', { name: 'Anonymous usage analysis' }).click()
  const usage = page.getByRole('switch', { name: /anonymous usage data/ })
  await expect(usage).not.toBeChecked()
  await expect(page.getByLabel('First name')).toHaveCount(0)
  await usage.click()
  await expect(usage).toBeChecked()
  expect(sent.at(-1)).toEqual(['usage', { on: true }])
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Delete registration' }).click()
  await expect(page.getByLabel('First name')).toBeVisible()

  state = { ...start, managed: true }
  await page.reload({ waitUntil: 'load' })
  await page.getByRole('button', { name: 'Anonymous usage analysis' }).click()
  await expect(page.locator('#reg-usage')).not.toBeChecked()
  await expect(page.getByText('Registration number')).toHaveCount(0)
})

// The own own AI provider in the general settings, then the evaluation of a run as text.
test('AI provider: set up, test, save, then evaluate a run', async ({ page }) => {
  await pinEnglish(page)
  const sent = []
  let evals = []
  let reply = { status: 'failed', reason: 'ai_key_rejected' }
  await page.route('**/api/ai/test', (r) => {
    sent.push(r.request().postDataJSON())
    return r.fulfill({ json: reply })
  })
  await page.route('**/api/ai/connection', (r) => {
    if (r.request().method() === 'GET') return r.fallback()
    sent.push(r.request().postDataJSON())
    return r.fulfill({ json: { status: 'ok' } })
  })
  await page.route('**/api/ai/evaluate', (r) => {
    sent.push(r.request().postDataJSON())
    evals = [
      {
        id: 1,
        mode: 'evaluate',
        verdict: 'critical',
        summary_md: 'Login is <b>broken</b>:\n```\nset x 1;\n```',
        model: 'm1',
        created_at: '2026-12-27T08:00:00Z',
      },
    ]
    return r.fulfill({ json: { status: 'ok', verdict: 'critical' } })
  })
  await page.route('**/api/ai_eval?*', (r) => r.fulfill({ json: evals }))

  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  await expect(page.getByText('Buttons must have discernible text', { exact: true })).toBeVisible()
  await (await aiEntry(page, 'Evaluation')).click()
  await page.getByRole('button', { name: 'Set up the AI provider' }).click() // not set up yet; its card is open
  await expect(page.getByLabel('Address', { exact: true })).toHaveValue('https://api.openai.com/v1')
  await page.getByLabel('Provider', { exact: true }).selectOption('anthropic')
  await expect(page.getByLabel('Address', { exact: true })).toHaveValue('https://api.anthropic.com')
  await page.getByLabel('Model').fill('m1')
  await page.getByLabel('API key').fill('typed-key')
  await page.getByRole('button', { name: 'Test connection' }).click()
  await expect(page.getByText('The provider rejects the key.')).toBeVisible()
  reply = { status: 'ok', ms: 1234 }
  await page.getByRole('button', { name: 'Test connection' }).click()
  await expect(page.getByText('Connected, answer after 1.2 s.')).toBeVisible()
  await page.locator('form').getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  expect(sent.at(-1)).toEqual({ provider: 'anthropic', address: 'https://api.anthropic.com', model: 'm1', key: 'typed-key' })
  await expect(page.getByLabel('API key')).toHaveValue('')

  await page.goBack()
  await (await aiEntry(page, 'Evaluation')).click()
  const card = page.locator('.sqa-result .sqa-card', { hasText: 'AI-generated' })
  await expect(card.getByText('Login is <b>broken</b>:')).toBeVisible() // plain text, never markup
  await expect(card.locator('pre')).toHaveText('set x 1;')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await card.getByRole('button', { name: 'Copy' }).click()
  await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('set x 1;')
  await expect(card.locator('.badge', { hasText: 'Critical' })).toBeVisible()
  expect(sent.at(-1)).toEqual({ run: 'run-aaa', lang: 'en' })
  await expect(page.getByText('AI-generated')).toHaveCount(1) // not a second time in the run details
  await page.getByRole('button', { name: 'AI tools' }).click()
  await expect(page.locator('.sqa-action-menu')).toContainText('to your AI provider')
  await expect(page.locator('.sqa-action-menu').getByRole('button')).toHaveCount(1)
  for (const name of ['AI tip', /task list/, 'Details and questions']) await expect(page.getByRole('button', { name })).toHaveCount(0)
})

test('AI evaluation: its steps, also when the page is opened again meanwhile', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), ai: true } })
  })
  let now = { step: 'wait', seconds: 25, failed: '' }
  let evals = []
  await page.route('**/api/ai/progress?*', (r) => {
    expect(new URL(r.request().url()).searchParams.get('job')).toBe('run:run-aaa')
    return r.fulfill({ json: now })
  })
  await page.route('**/api/ai_eval?*', (r) => r.fulfill({ json: evals }))
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  const steps = page.locator('.sqa-ai-steps')
  await expect(steps.getByRole('listitem')).toHaveCount(4)
  await expect(steps).toContainText('Waiting for the answer')
  await expect(steps).toContainText('up to 3 minutes')
  await page.getByRole('button', { name: 'AI tools' }).click()
  await expect(page.getByRole('button', { name: 'Evaluation' })).toBeDisabled()
  evals = [{ id: 1, mode: 'evaluate', verdict: 'ok', summary_md: 'All good.', model: 'm1', created_at: '2026-12-27T08:00:00Z' }]
  now = { step: '', seconds: 0, failed: '' }
  await expect(page.getByText('All good.')).toBeVisible()
  await expect(steps).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Evaluate again' })).toBeEnabled()

  // asked for here: every step is shown for a moment, a failure ends them
  let answer
  await page.route('**/api/ai/evaluate', (r) => {
    answer = r
  })
  now = { step: 'wait', seconds: 0, failed: '' }
  await page.getByRole('button', { name: 'Evaluate again' }).click()
  for (const text of ['Collecting the data', 'Writing the prompt', 'Sending it to your AI provider', 'Waiting for the answer']) {
    await expect(steps.locator('.fw-semibold')).toContainText(text)
  }
  await answer.fulfill({ json: { status: 'failed', reason: 'ai_timeout' } })
  await expect(page.getByRole('alert')).toContainText('did not answer in time')
  await expect(steps).toHaveCount(0)
})

test('AI prompt: every section has its own, the template can be changed and put back', async ({ page }) => {
  await ownRunner(page)
  await pinEnglish(page)
  const saved = []
  await page.route('**/api/ai/prompts', (r) => {
    saved.push(r.request().postDataJSON())
    return r.fulfill({ json: { status: 'ok' } })
  })
  for (const [path, area] of [
    ['qa', 'qa'],
    ['loadtest', 'performance'],
    ['security', 'security'],
    ['accessibility', 'accessibility'],
    ['seo', 'lighthouse'],
  ]) {
    await page.goto(BASE + path + '/settings', { waitUntil: 'load' })
    await expect(page.getByLabel('Your instruction')).toHaveValue('Template ' + area)
  }
  await page.getByLabel('Your instruction').fill('We use nginx.')
  const card = page.locator('.sqa-card', { has: page.getByLabel('Your instruction') })
  await card.getByRole('button', { name: 'Save prompt' }).click()
  await expect(card.getByText('Saved', { exact: true })).toBeVisible()
  await page.getByLabel('Your instruction').fill('Other')
  await card.getByRole('button', { name: 'Use the template' }).click()
  await expect(page.getByLabel('Your instruction')).toHaveValue('Template lighthouse')
  expect(saved).toEqual([{ area: 'lighthouse', text: 'We use nginx.' }])
})

test('AI: details about the website go along in every section', async ({ page }) => {
  await pinEnglish(page)
  const saved = []
  await page.route('**/api/ai/prompts', (r) => {
    saved.push(r.request().postDataJSON())
    return r.fulfill({ json: { status: 'ok' } })
  })
  await page.goto(BASE + 'settings', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'AI provider' }).click()
  await page.getByLabel('About your website').fill('A shop on WordPress.')
  await expect(page.getByRole('button', { name: 'Use the template' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Save details' }).click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  expect(saved).toEqual([{ area: 'site', text: 'A shop on WordPress.' }])
})

// Plugin contract with the reference plugin: page in the navigation, write route, slots.
test('plugins: own page, write, slot, a crash stays inside the slot', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'example', { waitUntil: 'load' })
  await expect(page.getByRole('heading', { name: 'Example page', exact: true })).toBeVisible()
  await expect(page.locator('.sqa-sidenav').getByRole('button', { name: 'Example page' })).toHaveAttribute('aria-current', 'page')
  await page.getByRole('button', { name: 'Save note' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'note 1' })).toBeVisible()
  await page.goto(BASE + 'settings', { waitUntil: 'load' })
  await expect(page.getByText('Example settings')).toBeVisible()
  await page.addInitScript(() => {
    globalThis.tbExampleCrash = true
  })
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  await expect(page.getByText('An extra feature could not be loaded.')).toBeVisible()
  await expect(page.locator('.sqa-sidenav').getByRole('button', { name: 'Overview' })).toBeVisible()
})

test('plugins: dialog from the menu, buttons and head of a section', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  await expect(page.getByText('Example section head accessibility')).toBeVisible()
  await expect(page.getByText('Example cover accessibility down: Some people cannot use your page properly, 1 first')).toBeAttached()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Example download' }).click()])
  expect(download.suggestedFilename()).toBe('example-accessibility.csv')
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Example export run-aaa' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Main menu' }).click()
  await page.locator('.sqa-menu-dropdown').getByRole('button', { name: 'Example dialog' }).click()
  await page.getByRole('button', { name: 'Close example' }).click()
  await expect(page.getByRole('dialog', { name: 'Example dialog' })).toHaveCount(0)
})

test('plugins: run row, filter with groups, settings and overview', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'accessibility', { waitUntil: 'load' })
  const rows = page.locator('.sqa-run-row')
  await expect(rows.nth(1)).toBeVisible()
  const all = await rows.count()
  await expect(page.getByText('Example row')).toHaveCount(all)
  await page.getByRole('button', { name: 'Example filter' }).click()
  await expect(rows).toHaveCount(1)
  await expect(page.getByText('Example group')).toBeVisible()

  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  await expect(page.getByText('Example head run-aaa')).toBeVisible()

  const written = []
  await page.route('**/api/sqa-config/write', async (route) => {
    written.push(route.request().postDataJSON())
    await route.fulfill({ json: { status: 'ok' } })
  })
  await page.goto(BASE + 'security/settings', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Example apply', exact: true }).click()
  await expect(page.getByText('Saved')).toBeVisible()
  expect(written[0].config).toMatchObject({ target_path: '/security', preset: 'baseline', target_domain: 'app.example.com' })
  await page.locator('input[type=text]').first().fill('/other')
  await expect(page.getByRole('button', { name: 'Example apply (dirty)' })).toBeVisible()

  await page.goto(BASE, { waitUntil: 'load' })
  await expect(page.getByText('Example overview')).toBeVisible()
  await page.goto(BASE + 'status', { waitUntil: 'load' })
  await expect(page.getByText('Example status')).toBeVisible()
})

test('overview: each section shows its light and opens', async ({ page }) => {
  await pinEnglish(page)
  const pick = async (suite) => await (await page.request.get(BASE + 'api/qa-runs?suite=' + suite)).json()
  const runs = [...(await pick('lighthouse')), ...(await pick('load'))]
  await page.route(/\/api\/qa-runs(\?(?!.*suite=\w).*)?$/, (route) => route.fulfill({ json: runs }))
  await page.goto(BASE, { waitUntil: 'load' })
  const row = (name) => page.locator('.sqa-tile').filter({ hasText: name })
  await expect(row('SEO & speed')).toContainText('Act now')
  await expect(row('SEO & speed')).toContainText('Your page is blocked for search engines')
  await expect(row('Security')).toContainText('No run yet')
  await expect(row('SEO & speed')).toContainText('66 of 100')
  await expect(row('SEO & speed').locator('.sqa-scale-track i')).toHaveCount(1)
  await expect(row('Security').locator('.sqa-scale-track')).toHaveCount(0)
  const sizes = async () => [
    ...new Set(
      (await Promise.all((await page.locator('.sqa-tile .sqa-biglight').all()).map((l) => l.boundingBox()))).map(
        (b) => `${Math.round(b.width)}x${Math.round(b.height)}`,
      ),
    ),
  ]
  // The longest wording stays on one line, so every light has the same size.
  const before = await sizes()
  expect(before).toHaveLength(1)
  await row('SEO & speed')
    .locator('.sqa-biglight')
    .evaluate((l) => {
      l.lastChild.textContent = 'Could be better'
    })
  expect(await sizes()).toEqual(before)
  await page.setViewportSize({ width: 360, height: 740 })
  expect(await sizes()).toHaveLength(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await row('SEO & speed').click()
  await expect(page).toHaveURL(BASE + 'seo')
})

test('overview: system status and load test engine lead to the status page, the load test or the settings', async ({ page }) => {
  await pinEnglish(page)
  let engine = { available: true, url: '', connected: false, unreadable: false }
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: false, auth: 'local', control: false, runner: true } })
  })
  await page.route('**/api/engine', (route) => route.fulfill({ json: engine }))
  await page.goto(BASE, { waitUntil: 'load' })
  await expect(page.getByRole('button', { name: 'TestBalloon Turbine' })).toContainText('Request access')
  await expect(page.getByRole('button', { name: 'System status' })).toContainText('services running')
  engine = { available: true, url: '', connected: true, unreadable: false, result: 'ok', minutes: 240 }
  await page.reload({ waitUntil: 'load' })
  await expect(page.getByRole('button', { name: 'TestBalloon Turbine' })).toContainText('240 min')
  engine = { available: true, url: '', connected: false, unreadable: false }
  await page.reload({ waitUntil: 'load' })
  await page.getByRole('button', { name: 'TestBalloon Turbine' }).click()
  await expect(page).toHaveURL(BASE + 'settings')
  await page.goto(BASE, { waitUntil: 'load' })
  await page.getByRole('button', { name: 'System status' }).click()
  await expect(page).toHaveURL(BASE + 'status')
})

test('plugins: one that does not load leaves the dashboard usable', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/plugins/tb_example/index.js', (route) => route.fulfill({ status: 500, body: '' }))
  await page.goto(BASE + 'example', { waitUntil: 'load' })
  await expect(page.getByText('An extra feature could not be loaded.')).toBeVisible()
  await expect(page).toHaveURL(BASE)
  await expect(page.locator('.sqa-sidenav').getByRole('button', { name: 'Overview' })).toBeVisible()
})

test('SEO & speed: verdict, parts and the first thing to do are explained, a blocked page is red', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'seo/runs/run-seo3', { waitUntil: 'load' })
  const result = page.locator('.sqa-result')
  await expect(page.locator('.sqa-biglight')).toHaveAttribute('data-state', 'down')
  await expect(page.locator('.sqa-last')).toContainText('Your page is blocked for search engines')
  await expect(result.locator('.sqa-part')).toHaveCount(3)
  await expect(result.locator('.sqa-part').nth(1)).toContainText('outweighs the score')
  const first = result.locator('.sqa-finding').first()
  await expect(first).toContainText('Act now')
  await expect(first).toContainText('Turn off the option in your CMS')
  await expect(first).toContainText('noindex')
  // An older run opens from the history and gets its own verdict.
  await result.locator('.sqa-history button').first().click()
  await expect(page).toHaveURL(BASE + 'seo/runs/run-seo2')
  await expect(page.locator('.sqa-biglight')).toHaveAttribute('data-state', 'warn')
})

test('SEO & speed: hiding an intended block removes it from the verdict', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'seo/runs/run-seo3', { waitUntil: 'load' })
  const result = page.locator('.sqa-result')
  let hidden = false
  await page.route('**/api/hide', (route) => {
    hidden = true
    return route.fulfill({ json: { status: 'ok' } })
  })
  await page.route('**/api/findings?*', async (route) => {
    const res = await route.fetch()
    const rows = (await res.json()).map((f) => ({ ...f, hidden: hidden && f.reference === 'audit:is-crawlable' }))
    return route.fulfill({ json: route.request().url().includes('include_hidden') ? rows : rows.filter((f) => !f.hidden) })
  })
  await result.locator('.sqa-finding').first().getByRole('button', { name: 'Hide', exact: true }).click()
  await expect(page.locator('.sqa-biglight')).toHaveAttribute('data-state', 'warn')
  await expect(page.locator('#hidden-findings').getByRole('button', { name: 'Show again' })).toHaveCount(1)
})

test('a finding is hidden permanently and shown again at the bottom of the page', async ({ page }) => {
  await pinEnglish(page)
  let rules = []
  const sent = []
  await page.route('**/api/ignore/list?*', (route) => route.fulfill({ json: { status: 'ok', result: rules } }))
  await page.route('**/api/ignore', (route) => {
    sent.push(route.request().postDataJSON())
    rules = [
      {
        uuid: 'r1',
        site: 'app.example.com',
        name: 'Page is blocked from indexing',
        reference: 'audit:is-crawlable',
        pages: null,
        reason: 'Staging',
        created_at: '2026-12-27T08:00:00Z',
      },
    ]
    return route.fulfill({ json: { status: 'ok', result: 1 } })
  })
  await page.route('**/api/ignore/undo', (route) => {
    sent.push(route.request().postDataJSON())
    rules = []
    return route.fulfill({ json: { status: 'ok', result: null } })
  })
  await page.goto(BASE + 'seo/runs/run-seo3', { waitUntil: 'load' })
  await page.locator('.sqa-finding').first().getByRole('button', { name: 'Hide permanently' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Reason (optional)').fill('Staging')
  await dialog.getByRole('button', { name: 'Hide permanently' }).click()
  await expect(dialog).toHaveCount(0)
  const card = page.locator('#hidden-findings')
  await expect(card).toContainText('Staging')
  await card.getByRole('button', { name: 'Show again' }).click()
  await expect(card).toContainText('Nothing hidden yet')
  expect(sent).toEqual([{ ids: [302], whole_site: true, reason: 'Staging' }, { uuid: 'r1' }])
})

// One box at the top: the verdict once, a reason only when the test failed, then the values behind the verdict. The buttons share one right edge.
test('open run: one box with one verdict, start again', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: true } })
  })
  await page.route('**/api/sqa-config/read', (route) => route.fulfill({ json: { config: { target_domain: 'app.example.com' }, meta: {} } }))
  await page.goto(BASE + 'loadtest/runs/load-2', { waitUntil: 'load' })
  const last = page.locator('.sqa-last')
  const top = page.locator('.sqa-result-top')
  await expect(page.locator('.sqa-biglight')).toHaveText('Act now')
  await expect(page.getByText('Too many requests fail under load').filter({ visible: true })).toHaveCount(1)
  await expect(top).toContainText('Failed: ')
  await expect(top.getByRole('button')).toHaveCount(0)
  await expect(last.getByRole('button', { name: 'AI tools' })).toBeVisible()
  const edges = await page
    .locator('.sqa-start, .sqa-last-actions .btn')
    .evaluateAll((all) => all.map((e) => [e.getBoundingClientRect().left, e.getBoundingClientRect().right].map(Math.round).join()))
  expect(edges).toHaveLength(4)
  expect(new Set(edges).size).toBe(1)
  await expect(page.locator('.sqa-result .sqa-card').nth(1)).toContainText('What this is based on')
  // No gap between the tile and what follows about the run.
  await expect
    .poll(() =>
      page.evaluate(() =>
        Math.round(document.querySelector('.sqa-result-top').getBoundingClientRect().top - document.querySelector('.sqa-last').getBoundingClientRect().bottom),
      ),
    )
    .toBe(0)
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.sqa-result .sqa-verdict')).toBeVisible() // print shows the box without the tile
  await expect(last).toBeHidden()
  for (const part of ['.sqa-skip', '.sqa-topnav', '.sqa-sidenav', '.sqa-start', '.sqa-footer']) await expect(page.locator(part).first()).toBeHidden()
  await page.emulateMedia({ media: 'screen' })
  // Page through the runs: load-2 is the last one, load-1 the one before.
  await expect(page.getByRole('button', { name: 'Next run' })).toBeDisabled()
  await page.getByRole('button', { name: 'Previous run' }).click()
  await expect(page).toHaveURL(BASE + 'loadtest/runs/load-1')
  await page.getByRole('button', { name: 'Next run' }).click()
  await expect(page).toHaveURL(BASE + 'loadtest/runs/load-2')
  await page.goBack()
  await expect(page).toHaveURL(BASE + 'loadtest/runs/load-1')
  await page.getByRole('button', { name: 'All runs' }).click()
  await expect(page).toHaveURL(BASE + 'loadtest')
  await expect(last).toBeVisible()
  await expect(last.getByRole('button', { name: 'Start again' })).toHaveCount(0)

  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  await last.getByRole('button', { name: 'Start again' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('SEO & speed: no horizontal scrolling at 320 px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto(BASE + 'seo/runs/run-seo3', { waitUntil: 'load' })
  await expect(page.locator('.sqa-biglight')).toBeVisible()
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(over).toBeLessThanOrEqual(0)
})

test('load test: the verdict names the reason and what to do', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'loadtest/runs/load-2', { waitUntil: 'load' })
  const result = page.locator('.sqa-result')
  await expect(page.locator('.sqa-biglight')).toHaveAttribute('data-state', 'down')
  await expect(page.locator('.sqa-last')).toContainText('Too many requests fail under load')
  await expect(result.locator('.sqa-finding').first()).toContainText('Check the server log')
})

test('load test: what every location reported stays with the result', async ({ page }) => {
  await pinEnglish(page)
  const at = Date.UTC(2026, 11, 29, 11, 30) / 1000
  const steps = [
    { n: 1, at, step: 'load', source: 'bfra', k: 1, users: 10, seconds: 60, connect_ms: 12, image: 'v0.1.8' },
    { n: 2, at: at + 10, step: 'loadnow', source: 'bfra', k: 2, t: 10, users: 10, requests: 80, errors: 0, avg_ms: 28, p95_ms: 66 },
    { n: 3, at: at + 60, step: 'loadend', source: 'bfra', k: 3, requests: 392, errors: 1, avg_ms: 28, p95_ms: 66 },
    { n: 4, at: at + 60, step: 'loadfailed', source: 'nbg1-2', k: 1, why: 'empty' },
  ]
  await page.route('**/api/run/steps?*', (r) => r.fulfill({ json: { status: 'succeeded', started: at - 5, finished: at + 70, now: at + 900, steps } }))
  await page.goto(BASE + 'loadtest/runs/load-1', { waitUntil: 'load' })
  const lines = page.getByRole('region', { name: 'Live log' }).getByRole('listitem')
  await expect(lines.filter({ hasText: 'Frankfurt' })).toHaveCount(3)
  await expect(lines.filter({ hasText: '392 requests' })).toContainText('28 ms')
  await expect(lines.filter({ hasText: 'Nuremberg' })).toContainText('not a single answer')
  // On paper nothing scrolls: the whole log is there.
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.sqa-log-steps')).toHaveCSS('max-height', 'none')
  await expect(page.locator('.sqa-log-steps')).toHaveCSS('overflow-y', 'visible')
  await page.emulateMedia({ media: 'screen' })
  await page.setViewportSize({ width: 360, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('saved tests: every action is reachable on a phone without sideways scrolling', async ({ page }) => {
  await pinEnglish(page)
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto(BASE + 'qa/tests', { waitUntil: 'load' })
  const row = savedCard(page).getByRole('row', { name: /Login flow/ })
  await expect(row.getByRole('button', { name: 'Run — Login flow' })).toBeVisible()
  await openRowMenu(row)
  for (const name of ['Duplicate', 'Rename', 'Identities', 'Export', 'Move to archive', 'Delete'])
    await expect(page.locator('.sqa-action-menu').getByRole('button', { name })).toBeVisible()
  for (const b of await page.locator('.sqa-action-menu button, .sqa-row-actions button').all()) {
    const box = await b.boundingBox()
    expect(box.x >= 0 && box.x + box.width <= 320).toBe(true)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('action menu: keyboard, outside click and only what the row offers', async ({ page }) => {
  await openAccessibility(page)
  const row = page.locator('.sqa-run-row').first()
  const menu = page.locator('.sqa-action-menu')
  const more = row.getByRole('button', { name: /^More actions/ })
  await more.focus()
  await page.keyboard.press('Enter')
  await expect(menu.getByRole('button').first()).toBeFocused()
  await expect(menu.getByRole('button', { name: 'Export CSV' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(more).toBeFocused()
  await more.click()
  await page.getByRole('heading', { name: 'Runs' }).click()
  await expect(menu).toHaveCount(0)
  await expect(page).toHaveURL(/\/accessibility$/) // the menu never opens the run behind it
  await more.click()
  const hidden = page.waitForRequest('**/api/hide')
  await menu.getByRole('button', { name: 'Hide', exact: true }).click()
  expect((await hidden).postDataJSON()).toMatchObject({ scope: 'run' })
})

test('accessibility: risk index and severities follow the verdict, the trend ends the page', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  const result = page.locator('.sqa-result')
  await expect(page.locator('.sqa-biglight')).toHaveAttribute('data-state', 'down')
  await expect(result.getByRole('img', { name: /^Risk index (6[7-9]|[7-9]\d|100) of 100$/ })).toBeVisible()
  await expect(result.getByRole('img', { name: 'High: 1, Low: 1' })).toBeVisible()
  await expect(result.locator('.sqa-card').nth(2)).toContainText('Risk index') // the values behind the verdict come first
  await expect(result.getByRole('img', { name: /^Risk index: \d+, \d+$/ })).toBeVisible()
})

// Several sources in a zone and small tests without minutes, as an engine offers them.
test('load test: sources per zone, small tests without minutes, blocked address', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: true } })
  })
  await page.route('**/api/sqa-config/read', (route) =>
    route.fulfill({ json: { config: { threads: 30, rampup: 0, duration: 120, target_domain: 'app.example.com' }, meta: { zones: [] } } }),
  )
  await page.route('**/api/run/list', (route) =>
    route.fulfill({ json: { runs: [{ task_uuid: 'load-src', kind: 'performance', status: 'running', created: 1766000000 }] } }),
  )
  await page.route('**/api/load/zones', (route) =>
    route.fulfill({
      json: {
        zones: [
          { zone: 'nbg1', ready: true, max_sources: 2, sources_now: 1 },
          { zone: 'ash', ready: false, on_demand: true, max_sources: 1 },
        ],
        minutes: 120,
        max_sources: 3,
        max_sources_zone: 2,
        free: { users: 100, minutes: 10, tests: 5, hours: 5 },
      },
    }),
  )
  const samples = [2, 4, 6].flatMap((t) =>
    ['nbg1', 'nbg1-2'].map((zone) => ({
      zone,
      t,
      span_ms: 2000,
      users: 10,
      requests: 20,
      errors: 10,
      avg_ms: 90,
      p95_ms: 100,
      connect_ms: 90,
      codes: { '2xx': 10, '4xx': 10, blocked: 10 },
    })),
  )
  await page.route('**/api/load/live?*', (route) =>
    route.fulfill({
      json: {
        run_uuid: 'load-src',
        status: 'running',
        error_code: '',
        cancelling: false,
        target: 'app.example.com',
        params: { threads: 20, rampup: 0, duration: 120, zones: ['nbg1'], sources: { nbg1: 2 }, path: '/', plan: '' },
        samples,
        found_place: { lat: 40.7, lon: -74 },
      },
    }),
  )
  const sent = []
  await page.route('**/api/run/start', (route) => {
    sent.push(route.request().postDataJSON().load)
    return route.fulfill({ json: { status: 'rejected', reason: 'free_used', next_free: 1798480000 } })
  })
  await page.goto(BASE + 'loadtest', { waitUntil: 'load' })
  const live = page.getByRole('region', { name: 'Live view' })
  await expect(live.getByRole('row', { name: /Nuremberg \(Hetzner\) \(2 sources\) 20 120 20/ })).toBeVisible()
  await expect(live.getByRole('alert')).toContainText('probably blocks the address')
  // The site is not in Europe, so the whole world is shown. Zooming works with buttons and keys, the plain wheel still scrolls the page.
  const map = live.locator('.sqa-map')
  const section = () => map.getAttribute('viewBox')
  const all = await section()
  await map.locator('[data-name^="Nuremberg"]').hover()
  await expect(live.locator('.sqa-map-tip')).toContainText('Nuremberg (Hetzner)')
  await live.getByRole('button', { name: 'Zoom in' }).click()
  expect(await section()).not.toBe(all)
  await live.getByRole('button', { name: 'Show the whole map' }).click()
  expect(await section()).toBe(all)
  await live.getByRole('group', { name: /^Map\. Arrow keys/ }).focus()
  await page.keyboard.press('+')
  const near = await section()
  expect(near).not.toBe(all)
  await page.keyboard.press('ArrowLeft')
  expect(await section()).not.toBe(near)
  await map.hover()
  const at = await section()
  await page.mouse.wheel(0, 40)
  expect(await section()).toBe(at)
  await live.getByRole('button', { name: 'Europe', exact: true }).click()
  await expect(live.getByRole('img', { name: /^Map of Europe with the zones/ })).toBeVisible()
  await live.getByRole('button', { name: 'World', exact: true }).click()
  await expect(live.locator('.sqa-map-arc')).toHaveCount(2)
  await expect(live.getByText('Each line stands for one source, at most 5 per location.')).toBeVisible()

  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Set up test' }).click()
  await dialog.getByRole('button', { name: 'Next' }).click()
  await expect(dialog.getByLabel('Start without load test minutes')).toBeChecked()
  await expect(dialog.getByText(/uses at most/i)).toHaveCount(0)
  await toStart(dialog)
  await dialog.getByRole('checkbox', { name: /^I own this website/ }).check()
  await dialog.getByRole('button', { name: 'Start load test' }).click()
  await expect(page.getByText(/used up for now. The next one is possible from .*2026/)).toBeVisible()

  await page.getByRole('button', { name: 'Set up test' }).click()
  await dialog.getByRole('button', { name: 'Next' }).click()
  const more = dialog.getByRole('button', { name: 'One source more in Nuremberg' })
  await more.click()
  await expect(more).toBeDisabled() // two are the most here
  await expect(dialog.getByRole('group', { name: 'Sources in Nuremberg' })).toContainText('2 sources')
  await expect(dialog.getByRole('complementary', { name: 'Your load test' })).toContainText('Nuremberg (Hetzner)')
  await expect(dialog.getByRole('img', { name: 'Map of Europe, chosen locations: Nuremberg (Hetzner) × 2' })).toBeVisible()
  await expect(dialog.getByLabel('Start without load test minutes')).toHaveCount(0)
  await dialog.getByRole('checkbox', { name: /USA/ }).check()
  await expect(dialog.getByRole('group', { name: /Sources in/ })).toHaveCount(1) // only one server in the USA
  await expect(dialog.getByText('30 VU are split between 3 sources, about 10 each.')).toBeVisible()
  await expect(dialog.getByText('Balance: 120 minutes, at least 105 afterwards.')).toBeVisible()
  await toStart(dialog)
  await dialog.getByRole('checkbox', { name: /^I own this website/ }).check()
  await dialog.getByRole('button', { name: 'Start load test' }).click()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent).toEqual([
    { threads: 30, rampup: 0, duration: 120, zones: ['nbg1'], path: '/', free: true },
    { threads: 30, rampup: 0, duration: 300, zones: ['nbg1', 'ash'], sources: { nbg1: 2 }, path: '/' }, // no small test any more
  ])
})

// Sources at Hetzner and Bunny in one load test: three zones with three sources each, limits per cloud and per source.
test('load test: Hetzner and Bunny mixed', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: true } })
  })
  await page.route('**/api/sqa-config/read', (route) =>
    route.fulfill({ json: { config: { threads: 30, rampup: 0, duration: 60, target_domain: 'app.example.com' }, meta: { zones: [] } } }),
  )
  await page.route('**/api/run/list', (route) => route.fulfill({ json: { runs: [] } }))
  const zones = ['nbg1', 'ash', 'sin', 'bfra', 'bmad', 'bsto', 'blax', 'bsao', 'bjnb', 'btyo', 'bsyd'].map((zone) => ({
    zone,
    ready: zone === 'nbg1',
    on_demand: true,
    max_sources: 3,
    sources_now: zone === 'nbg1' ? 3 : 0,
  }))
  await page.route('**/api/load/zones', (route) =>
    route.fulfill({
      json: { zones, max_sources: 9, max_sources_zone: 3, max_zones: 3, max_users: 4500, max_minutes: 20, providers: { hetzner: 3, bunny: 9 } },
    }),
  )
  let sent
  await page.route('**/api/run/start', (route) => {
    sent = route.request().postDataJSON().load
    return route.fulfill({ json: { status: 'rejected', reason: 'many_sources' } })
  })
  await page.goto(BASE + 'loadtest', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Set up test' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Virtual users (VU), 3–4500')).toBeVisible()
  await expect(dialog.getByLabel('Duration (minutes)').getByRole('option')).toHaveText(['5', '10', '15', '20'])
  await expect(dialog.getByText(/^Your limit per load test .* 4500 virtual users .* 20 minutes\./)).toBeVisible()
  await expect(dialog.getByRole('link', { name: 'Request a higher limit' })).toHaveAttribute('href', 'https://app.testballoon.com/my/?lang=en')
  await dialog.locator('#load-threads').fill('4500')
  await dialog.getByRole('button', { name: 'Next' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('4500 VU need at least 9 sources, because each one handles at most 500.')
  await expect(dialog.getByRole('button', { name: 'Next' })).toBeDisabled()
  const more = async (zone) => {
    for (let i = 0; i < 2; i++) await dialog.getByRole('button', { name: `One source more in ${zone}` }).click()
  }
  await more('Nuremberg')
  await expect(dialog.getByText('Hetzner: more than 3 sources per test')).toBeVisible()
  await expect(dialog.getByRole('checkbox', { name: /Ashburn/ })).toBeDisabled() // no more servers at Hetzner
  const germany = dialog.getByRole('button', { name: 'Germany', exact: true })
  await germany.click()
  await expect(dialog.getByRole('checkbox', { name: /Frankfurt/ })).toHaveCount(0) // closed
  await germany.click()
  await expect(dialog.getByRole('group', { name: 'EU (excl. Germany)' }).getByRole('checkbox')).toHaveCount(2)
  await expect(dialog.getByText(/^Your settings and test data only go to the locations you choose/)).toBeVisible()
  await dialog.getByRole('checkbox', { name: /Frankfurt/ }).check()
  await more('Frankfurt')
  await expect(dialog.getByRole('img', { name: 'Map of Europe, chosen locations: Nuremberg (Hetzner) × 3, Frankfurt (bunny.net) × 3' })).toBeVisible()
  await dialog.getByRole('button', { name: 'World', exact: true }).click()
  await dialog.locator('.sqa-zonemap-zone[data-name^="Tokyo"]').click() // on the map
  await more('Tokyo')
  const chosen = dialog.getByRole('complementary', { name: 'Your load test' })
  await expect(dialog.locator('.sqa-zonetile.on')).toHaveCount(3)
  await expect(chosen).toContainText('Tokyo (bunny.net)')
  await dialog.locator('.sqa-zonemap-frame').click({ position: { x: 4, y: 4 } }) // a click on Europe enlarges it
  await expect(dialog.getByText('Not on this map: Tokyo (bunny.net)')).toBeVisible()
  const search = dialog.getByRole('searchbox', { name: 'Search locations' })
  await search.fill('japan bunny')
  await expect(dialog.getByRole('checkbox', { name: /^(Nuremberg|Tokyo|Madrid)/ })).toHaveCount(1)
  await search.fill('nowhere')
  await expect(dialog.getByText('No location found.')).toBeVisible()
  await search.fill('')
  const providers = dialog.locator('[data-part="load-providers"]')
  await providers.getByRole('button', { name: 'Help' }).last().click()
  await expect(dialog.getByText(/Company: BunnyWay d\.o\.o\., Slovenia\s+Location: Frankfurt, Tokyo/)).toBeVisible()
  await expect(dialog.getByText(/Outside the EU: Tokyo\./)).toBeVisible()
  await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: 'World', exact: true }).click()
  await dialog.getByRole('checkbox', { name: /^Tokyo/ }).uncheck()
  await expect(dialog.locator('.sqa-zonetile.on')).toHaveCount(2)
  await dialog.locator('.sqa-zonemap-zone[data-name^="Tokyo"]').click()
  await expect(dialog.getByRole('group', { name: 'Sources in Tokyo' })).toContainText('1 source') // starts over with one
  await more('Tokyo')
  await expect(dialog.getByRole('checkbox', { name: /Sydney/ })).toBeDisabled() // three locations are the most
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(dialog.getByText('4500 VU are split between 9 sources, about 500 each.')).toBeVisible()
  await toStart(dialog)
  await dialog.getByRole('checkbox', { name: /^I own this website/ }).check()
  await dialog.getByRole('button', { name: 'Start load test' }).click()
  await expect
    .poll(() => sent)
    .toEqual({ threads: 4500, rampup: 0, duration: 300, zones: ['nbg1', 'bfra', 'btyo'], sources: { nbg1: 3, bfra: 3, btyo: 3 }, path: '/' })
})

// A load test that finds no free server says so and can be stopped from the live view and the list.
test('load test: a waiting run names its reason and has a stop button', async ({ page }) => {
  await pinEnglish(page)
  let state = {
    status: 'queued',
    cancelling: false,
    waiting_for: ['ash'],
    waiting_places: [
      { zone: 'nbg1', need: 1, ready: 1, state: 'ready' },
      { zone: 'ash', need: 2, ready: 1, state: 'start', sources: ['ready', 'preparing'] },
    ],
  }
  const stopped = []
  await page.route('**/api/run/list', (route) =>
    route.fulfill({ json: { runs: [{ task_uuid: 'load-wait', kind: 'performance', created: 1766000000, ...state }] } }),
  )
  await page.route('**/api/load/live?*', (route) =>
    route.fulfill({
      json: {
        run_uuid: 'load-wait',
        error_code: '',
        target: 'app.example.com',
        samples: [],
        params: { threads: 20, rampup: 0, duration: 120, zones: ['nbg1', 'ash', 'sin'], sources: { ash: 2 }, path: '/', plan: '' },
        ...state,
      },
    }),
  )
  await page.route('**/api/run/cancel', (route) => {
    stopped.push(route.request().postDataJSON().task_uuid)
    state = { status: 'running', cancelling: true, waiting_for: [] }
    return route.fulfill({ json: { status: 'cancelling', task_uuid: 'load-wait' } })
  })
  await page.goto(BASE + 'loadtest', { waitUntil: 'load' })
  const live = page.getByRole('region', { name: 'Live view' })
  await expect(live.getByRole('status').getByText('No load yet')).toBeVisible()
  await expect(page).toHaveTitle('Waiting · app.example.com')
  const lights = live.getByRole('list', { name: 'What is ready and what still waits' }).getByRole('listitem')
  await expect(lights).toContainText([
    /Order.*Accepted/,
    /Nuremberg.*Ready/,
    /Ashburn, USA \(Hetzner\).*1 of 2 sources ready.*Source 1.*Ready.*Source 2.*Started, being prepared/,
    /Singapore.*Ready/,
    /Begins as soon as all are ready/,
  ])
  if (process.env.SHOTS) await live.screenshot({ path: `${process.env.SHOTS}/wait.png` })
  await expect(page.locator('.sqa-run-row').getByText('Queued, waiting for: Ashburn, USA (Hetzner)')).toBeVisible()
  await expect(page.locator('.sqa-run-row').getByRole('button', { name: 'Stop' })).toBeVisible()
  await live.getByRole('button', { name: 'Stop for free' }).click()
  await expect(live.getByText('The load test is being stopped')).toBeVisible()
  await expect(live.getByRole('button', { name: 'Stopping' })).toBeDisabled()
  await expect(page.locator('.sqa-run-row').getByRole('button', { name: 'Stopping' })).toBeDisabled()
  expect(stopped).toEqual(['load-wait'])
})

// What stopping costs stands next to the button, as long as the account counts that way.
test('load test: the start shows clearly, with the cost of stopping', async ({ page }) => {
  await pinEnglish(page)
  let rates = [{ users: 300, minutes: 1, least: 5 }]
  const sample = { zone: 'nbg1', t: 8, span_ms: 2000, users: 20, requests: 20, errors: 0, avg_ms: 200, p95_ms: 300, connect_ms: 12, codes: { '2xx': 20 } }
  await page.route('**/api/load/zones', (route) => route.fulfill({ json: { zones: [], rates } }))
  await page.route('**/api/run/list', (route) =>
    route.fulfill({ json: { runs: [{ task_uuid: 'load-on', kind: 'performance', created: 1766000000, status: 'running' }] } }),
  )
  await page.route('**/api/load/live?*', (route) =>
    route.fulfill({
      json: {
        run_uuid: 'load-on',
        status: 'running',
        started: 1766000000,
        error_code: '',
        target: 'app.example.com',
        samples: [sample],
        params: { threads: 20, rampup: 0, duration: 300, zones: ['nbg1'], path: '/', plan: '' },
      },
    }),
  )
  const box = page.locator('[data-part=live-phase]')
  const costs = box.getByText('You are charged to the end of the current 5-minute block.')
  await page.goto(BASE + 'loadtest', { waitUntil: 'load' })
  await expect(box.getByRole('status')).toHaveText('Here we go: the load test is running')
  await expect(box.getByText(/^Since .* · 0:08 of 5:00 minutes$/)).toBeVisible()
  await expect(costs).toBeVisible()
  await expect(page).toHaveTitle('▶ Load test running · app.example.com')
  rates = [{ users: 500, minutes: 1 }]
  const asked = page.waitForResponse('**/api/load/zones')
  await page.reload({ waitUntil: 'load' })
  await asked
  await expect(box.getByRole('button', { name: 'Stop' })).toBeVisible()
  await expect(costs).toHaveCount(0)
})

// All sources are ready: the seconds until the load starts are counted down, then the first values are awaited.
test('load test: the last seconds before the load are counted down', async ({ page }) => {
  await pinEnglish(page)
  let more = {}
  await page.route('**/api/run/list', (route) =>
    route.fulfill({ json: { runs: [{ task_uuid: 'load-soon', kind: 'performance', created: 1766000000, status: 'running' }] } }),
  )
  await page.route('**/api/load/live?*', (route) =>
    route.fulfill({
      json: {
        run_uuid: 'load-soon',
        status: 'running',
        error_code: '',
        target: 'app.example.com',
        samples: [],
        params: { threads: 20, rampup: 0, duration: 300, zones: ['alon'], path: '/', plan: '' },
        ...more,
      },
    }),
  )
  const box = page.locator('[data-part=live-phase]')
  await page.goto(BASE + 'loadtest', { waitUntil: 'load' })
  await expect(box.getByText('The locations are being prepared.')).toBeVisible() // an engine that does not say it
  more = { starts_in: 5 }
  await expect(box.getByText(/^The load starts in [45] seconds\.$/)).toBeVisible()
  if (process.env.SHOTS) await box.screenshot({ path: `${process.env.SHOTS}/soon.png` })
  more = { starts_in: null }
  await expect(box.getByText('The load starts any moment.')).toBeVisible({ timeout: 8_000 })
  await expect(box.getByRole('status')).toHaveText('About to start')
})

// Not every source started: the user decides, sees what it costs and can start the same test again.
for (const [name, width] of [
  ['desktop', 1280],
  ['phone', 390],
]) {
  test(`load test: question at a partial start, charge and start again (${name})`, async ({ page }) => {
    await pinEnglish(page)
    await page.setViewportSize({ width, height: 844 })
    const params = { threads: 60, rampup: 10, duration: 120, zones: ['nbg1', 'ash'], sources: { ash: 2 }, path: '/kurse', plan: '' }
    const answers = []
    let state = { status: 'queued', offer: { sources: { nbg1: 1, ash: 1 }, threads: 40, minutes: 4, seconds_left: 200 }, minutes: null, error_code: '' }
    await page.route('**/api/config', async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, json: { ...(await response.json()), managed: true } })
    })
    await page.route('**/api/sqa-config/read', (route) =>
      route.fulfill({ json: { config: { threads: 5, rampup: 0, duration: 60, target_path: '/', target_domain: 'app.example.com' }, meta: { zones: [] } } }),
    )
    await page.route('**/api/load/zones', (route) =>
      route.fulfill({ json: { max_sources: 9, zones: ['nbg1', 'ash'].map((zone) => ({ zone, ready: true, max_sources: 3 })) } }),
    )
    await page.route('**/api/run/list', (route) =>
      route.fulfill({ json: { runs: [{ task_uuid: 'load-ask', kind: 'performance', created: 1766000000, ...state, offer: !!state.offer }] } }),
    )
    await page.route('**/api/load/live?*', (route) =>
      route.fulfill({
        json: { run_uuid: 'load-ask', target: 'app.example.com', tested: { target: 'https://app.example.com/kurse', name: '' }, samples: [], params, ...state },
      }),
    )
    await page.route('**/api/load/continue', (route) => {
      answers.push(route.request().postDataJSON())
      return route.fulfill({ json: { status: 'rejected', reason: 'offer_changed' } })
    })
    await page.route('**/api/run/cancel', (route) => {
      state = { status: 'cancelled', offer: null, minutes: 0, error_code: 'cancelled' }
      return route.fulfill({ json: { status: 'cancelling', task_uuid: 'load-ask' } })
    })
    await page.goto(BASE + 'loadtest', { waitUntil: 'load' })
    const live = page.getByRole('region', { name: 'Live view' })
    await expect(live.getByRole('heading', { name: 'app.example.com' })).toBeVisible()
    await expect(live.getByText('https://app.example.com/kurse')).toBeVisible()
    const ask = page.locator('[data-part=load-offer]')
    await expect(ask).toContainText(
      'Missing: Ashburn, USA (Hetzner) (1 of 2 sources). With the rest you test with 40 virtual users (VU) for at most 4 instead of 6 load test minutes.',
    )
    await expect(page.locator('.sqa-run-row').getByText('Not all locations are ready: continue or stop?')).toBeVisible()
    await ask.getByRole('button', { name: 'Continue with the rest' }).click()
    await expect(ask).toContainText('Please check the new offer')
    expect(answers).toEqual([{ run: 'load-ask', sources: { nbg1: 1, ash: 1 } }])
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ask-${name}.png`, fullPage: true })
    await ask.getByRole('button', { name: 'Stop without using minutes' }).click()
    await expect(live.getByText('The load test was stopped')).toBeVisible()
    await expect(live.getByText('No load test minutes were used.')).toBeVisible()
    await expect(ask).toHaveCount(0)
    await expect(page.locator('.sqa-run-row').getByText('0 minutes', { exact: true })).toBeVisible()
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ended-${name}.png`, fullPage: true })
    await live.getByRole('button', { name: 'Start again' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.locator('#load-threads')).toHaveValue('60')
    await expect(dialog.locator('#load-plan option:checked')).toContainText('/kurse')
    await expect(dialog.locator('.sqa-summary')).toContainText('Nuremberg') // the locations of that run, at once
    await expect(dialog.getByText('Choose in the next step')).toHaveCount(0)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/again-${name}.png` })
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  })
}

// Load test from several zones: zones in the start dialog, live view with map, values, lines and table.
const LIVE_SAMPLES = [2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24].flatMap((t) =>
  [
    ['nbg1', 6],
    ['ash', 98],
    ['sin', 172],
  ].map(([zone, connect_ms]) => ({
    zone,
    t,
    span_ms: 2000,
    users: 10,
    requests: 20,
    errors: 0,
    avg_ms: 200 + connect_ms,
    p95_ms: 600,
    connect_ms,
    codes: { '2xx': 20 },
  })),
)

for (const [name, width] of [
  ['desktop', 1280],
  ['phone', 390],
]) {
  test(`load test: live view and zone selection (${name})`, async ({ page }) => {
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await pinEnglish(page)
    await page.setViewportSize({ width, height: 844 })
    await page.route('**/api/config', async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, json: { ...(await response.json()), managed: true } })
    })
    await page.route('**/api/sqa-config/read', (route) =>
      route.fulfill({ json: { config: { threads: 30, rampup: 0, duration: 61, target_domain: 'app.example.com' }, meta: { zones: [] } } }),
    )
    await page.route('**/api/run/list', (route) =>
      route.fulfill({ json: { runs: [{ task_uuid: 'load-live', kind: 'performance', status: 'running', created: 1766000000 }] } }),
    )
    await page.route('**/api/load/zones', (route) =>
      route.fulfill({
        json: {
          zones: [
            { zone: 'nbg1', ready: true },
            { zone: 'ash', ready: true },
            { zone: 'sin', ready: false },
          ],
          minutes: 120,
        },
      }),
    )
    let found = null
    const places = [] // what the user saved; the server names the last one with every answer
    await page.route('**/api/load/live?*', (route) => {
      const after = Number(new URL(route.request().url()).searchParams.get('after'))
      return route.fulfill({
        json: {
          run_uuid: 'load-live',
          status: 'running',
          error_code: '',
          cancelling: false,
          target: 'app.example.com',
          params: { threads: 30, rampup: 0, duration: 120, zones: ['nbg1', 'ash', 'sin'], path: '/', plan: '' },
          samples: LIVE_SAMPLES.filter((s) => s.t > after),
          found_place: found,
          place: places.at(-1)?.place ?? null,
        },
      })
    })
    let sent
    await page.route('**/api/run/start', (route) => {
      sent = route.request().postDataJSON()
      return route.fulfill({ json: { status: 'rejected', reason: 'zone_unavailable' } })
    })
    await page.goto(BASE + 'loadtest', { waitUntil: 'load' })
    const live = page.getByRole('region', { name: 'Live view' })
    await expect(live.getByText('The load test is running')).toBeVisible()
    await expect(page).toHaveTitle('▶ Load test running · ' + (await live.getByRole('heading', { level: 2 }).nth(1).textContent()))
    await expect(live.getByRole('img', { name: /World map.*Nuremberg \(Hetzner\): 10 VU.*Singapore \(Hetzner\): 10 VU/ })).toBeVisible()
    await expect(live.getByText(/closest to the zone Nuremberg/)).toBeVisible()
    await expect(live.locator('canvas')).toHaveCount(4)
    await expect(live.getByRole('row', { name: /All zones 30 720 30/ })).toBeVisible()
    await expect(live.getByText(/^Website re/)).toHaveCount(3) // what the rating of a place is about
    await expect(live.getByText(/not for our servers/)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

    // The user corrects the estimated location: by city, by a click on the map, back to the estimate.
    await page.route('**/api/load/place', (route) => {
      places.push(route.request().postDataJSON())
      return route.fulfill({ json: { status: 'ok' } })
    })
    await live.getByRole('button', { name: 'Change location' }).click()
    await live.getByRole('searchbox').fill('berl')
    await live.getByRole('button', { name: 'Berlin (DE)' }).click()
    await expect(live.getByText('Your site, location set by you: Berlin')).toBeVisible()
    await live.getByRole('button', { name: 'Change location' }).click()
    const map = live.getByRole('img', { name: /World map/ })
    const box = await map.boundingBox()
    await map.click({ position: { x: box.width * 0.3, y: box.height * 0.32 } })
    await expect(live.getByText(/location set by you/)).not.toContainText('Berlin')
    await live.getByRole('button', { name: 'Change location' }).click()
    await live.getByRole('button', { name: 'Estimate automatically again' }).click()
    await expect(live.getByText(/closest to the zone Nuremberg/)).toBeVisible()
    found = { lat: 50.12, lon: 8.68 } // the address of the site is known: better than the estimate, credit included
    await page.reload({ waitUntil: 'load' })
    await expect(live.getByText('Your site, location from the IP address: Frankfurt')).toBeVisible()
    await expect(live.getByRole('link', { name: 'IP Geolocation by DB-IP' })).toHaveAttribute('href', 'https://db-ip.com')
    expect(places.map((p) => p.run)).toEqual(['load-live', 'load-live', 'load-live'])
    expect(places[0].place).toEqual({ lat: 52.52, lon: 13.4 })
    expect(places[1].place.lon).toBeLessThan(-40)
    expect(places[2].place).toBe(null)

    await page.getByRole('button', { name: 'Set up test' }).click()
    const dialog = page.getByRole('dialog')
    const zone = (label) => dialog.getByRole('checkbox', { name: label })
    await dialog.getByRole('button', { name: 'Next' }).click()
    await expect(zone('Nuremberg')).toBeChecked()
    await expect(zone(/Singapore/)).toBeDisabled()
    await zone('Nuremberg').uncheck()
    await expect(dialog.getByRole('button', { name: 'Next' })).toBeDisabled()
    await zone('Nuremberg').check()
    await zone('Ashburn, USA (Hetzner)').check()
    await expect(dialog.getByText('Balance: 120 minutes, at least 110 afterwards.')).toBeVisible()
    await toStart(dialog)
    await dialog.getByRole('checkbox', { name: /^I own this website/ }).check()
    await dialog.getByRole('button', { name: 'Start load test' }).click()
    await expect(page.getByText('A chosen zone is not available right now. Nothing was charged.')).toBeVisible()
    expect(sent.load).toEqual({ threads: 30, rampup: 0, duration: 300, zones: ['nbg1', 'ash'], path: '/' })

    // Queued shows a message; once the test runs it makes room for the live view.
    let state = 'queued'
    await page.route('**/api/run/start', (route) => route.fulfill({ json: { status: 'queued', task_uuid: 'load-live', kind: 'performance' } }))
    await page.route('**/api/run/status', (route) => route.fulfill({ json: { task_status: state, terminal: false } }))
    await page.getByRole('button', { name: 'Set up test' }).click()
    await toStart(dialog)
    await dialog.getByRole('checkbox', { name: /^I own this website/ }).check()
    await dialog.getByRole('button', { name: 'Start load test' }).click()
    await expect(page.getByText('Load test queued.')).toBeVisible()
    state = 'running'
    await expect(page.getByText('Load test queued.')).toHaveCount(0, { timeout: 15_000 })

    if (name === 'phone') {
      // the table scrolls sideways, the zone stays in view
      const table = live.locator('.table-responsive')
      await table.evaluate((e) => e.scrollIntoView({ block: 'center' }))
      await table.evaluate((e) => {
        e.scrollLeft = e.scrollWidth
      })
      expect(await table.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0)
      await expect(live.getByRole('columnheader', { name: 'Connection time' })).toBeInViewport({ ratio: 1 })
      await expect(live.getByRole('rowheader', { name: 'Singapore' })).toBeInViewport({ ratio: 1 })
    }
    expect(errors).toEqual([])
  })
}

test('load test: a closed run leaves nothing on the page', async ({ page }) => {
  await pinEnglish(page)
  const params = { threads: 30, rampup: 0, duration: 24, zones: ['nbg1', 'ash', 'sin'], path: '/', plan: '' }
  const run = (n, status) => ({
    id: n,
    run_uuid: `load-${n}`,
    suite: 'load',
    status,
    target: 'https://app.example.com/',
    created_at: `2026-09-0${n}T08:00:00Z`,
    duration_ms: 24000,
    passed: 1,
    failed: 0,
    skipped: 0,
    origin: 'manual',
    hidden: false,
    kpis: {
      samples: 720,
      error_pct: 0,
      avg_ms: 250,
      p95_ms: 600,
      max_ms: 800,
      rps: 30,
      params,
      zones: params.zones.map((zone) => ({ zone, samples: 240, codes: { '2xx': 240 } })),
    },
  })
  const runs = [run(2, 'cancelled'), run(1, 'passed')]
  await page.route('**/api/qa-runs*', (route) => route.fulfill({ json: runs }))
  await page.route('**/api/compare?*', (route) => route.fulfill({ json: { runs: [runs[route.request().url().includes('load-2') ? 0 : 1]] } }))
  await page.route('**/api/run/list', (route) => route.fulfill({ json: { runs: [] } }))
  await page.route('**/api/load/live?*', (route) =>
    route.fulfill({
      json: { run_uuid: 'load-1', status: 'succeeded', error_code: '', cancelling: false, target: 'app.example.com', samples: LIVE_SAMPLES, params },
    }),
  )
  await page.goto(BASE + 'loadtest', { waitUntil: 'load' })
  const rows = page.locator('.sqa-run-row')
  const detail = page.locator('.sqa-run-detail')
  for (const [n, close] of [
    [0, () => page.goBack()],
    [1, () => page.getByRole('button', { name: 'All runs' }).click()],
    [0, () => page.reload()],
  ]) {
    await rows.nth(n).click()
    await expect(page).toHaveURL(BASE + `loadtest/runs/load-${2 - n}`)
    await expect(detail).toHaveCount(1)
    await expect(page.getByText('Live log', { exact: true })).toHaveCount(1)
    await close()
    if (page.url() !== BASE + 'loadtest') {
      await expect(detail).toHaveCount(1)
      await page.goBack()
    } // a reloaded run is still one
    await expect(page).toHaveURL(BASE + 'loadtest')
    await expect(rows).toHaveCount(2)
    await expect(detail).toHaveCount(0)
  }
  // Paging shows one run at a time, also in the next section.
  await rows.nth(0).click()
  for (const [name, n] of [
    ['Previous run', 1],
    ['Next run', 2],
    ['Previous run', 1],
  ]) {
    await page.getByRole('button', { name }).click()
    await expect(page).toHaveURL(BASE + `loadtest/runs/load-${n}`)
    await expect(detail).toHaveCount(1)
    await expect(page.getByText('Live log', { exact: true })).toHaveCount(1)
  }
  await page.evaluate(() => {
    history.pushState(null, '', '/seo')
    dispatchEvent(new PopStateEvent('popstate'))
  })
  await expect(page.getByText('Live log', { exact: true })).toHaveCount(0)
  await expect(detail).toHaveCount(0)
})

test('results: every check is named, a number opens its checks, an old run says that it has no list', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  const result = page.locator('.sqa-result')
  await expect(result).toContainText('2 pages')
  const rows = page.locator('.sqa-checks tbody tr')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('app.example.com/dash')
  await expect(rows.nth(1)).toContainText('nothing found')
  const filter = page.getByRole('group', { name: 'Filter by result' })
  await filter.getByRole('button').last().click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('app.example.com/login')
  await page.route('**/api/checks*', (r) => r.fulfill({ json: { checks: null } }))
  await page.reload()
  await expect(result).toContainText('This run stored no list of its checks')
  await expect(rows).toHaveCount(0)
})

test('monitoring: verdict, checks, outages, form, light on the overview', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'monitoring', { waitUntil: 'load' })
  await expect(page.locator('.sqa-verdict')).toHaveAttribute('data-state', 'down')
  const tile = (name) => page.locator('.sqa-tile').filter({ hasText: name })
  await expect(page.locator('.sqa-tile').first()).toContainText('error status')
  await expect(tile('/shop')).toContainText('96.52 %')
  await expect(page.getByRole('group', { name: 'Filter by state' })).toHaveCount(0)
  await tile('/shop').click()
  await expect(page.locator('.sqa-tile')).toHaveCount(0)
  await expect(page.getByText('error status').first()).toBeVisible()
  await expect(page.getByText('no answer within 10 seconds')).toBeVisible()
  await expect(page.locator('canvas')).toBeVisible()
  await page.getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('This cannot be undone.')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()

  // The dashboard itself: no place of the three, no delete, and what it cannot do.
  await page.getByRole('button', { name: 'All checks' }).click()
  await expect(tile('/shop')).toBeFocused()
  await expect(page.getByText('2 of 3')).toBeVisible()
  await tile('This dashboard').click()
  await expect(page.getByRole('note')).toContainText('a check from outside')
  await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Edit' }).click()
  await expect(page.getByLabel('Check every')).toBeVisible()
  await expect(page.getByLabel('Page', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'All checks' }).click()

  await page.getByRole('button', { name: 'Add check' }).click()
  await page.getByLabel('Page', { exact: true }).fill('https://other.example/')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('alert')).toContainText('a page of this domain')
  // A kind of check of a plugin: its fields, its shortest interval, its form below.
  await page.getByLabel('Page', { exact: true }).fill('/')
  await page.getByLabel('Example check').check()
  await page.getByLabel('Example value').fill('7')
  await expect(page.getByLabel('Page', { exact: true })).toHaveValue('/example-7')
  await expect(page.getByLabel('Check every')).toHaveValue('600')
  await expect(page.getByText('Example below 7')).toBeVisible()
  await page.route('**/api/monitor/save', (route) => route.fulfill({ status: 400, json: { error: 'example_refused' } }), { times: 1 })
  const kind = page.waitForRequest('**/api/monitor/save')
  await page.getByRole('button', { name: 'Save' }).click()
  expect((await kind).postDataJSON()).toMatchObject({ path: '/example-7', kind: 'example', config: { value: '7' }, cert_check: true })
  await expect(page.getByRole('alert')).toContainText('Example says no')
  await page.getByLabel('Example check').uncheck()
  await page.getByLabel('Monitor the SSL certificate').uncheck()
  await page.getByLabel('Page', { exact: true }).fill('/shop')
  const sent = page.waitForRequest('**/api/monitor/save')
  await page.getByRole('button', { name: 'Save' }).click()
  expect((await sent).postDataJSON()).toMatchObject({
    domain: 'app.example.com',
    path: '/shop',
    interval_s: 600,
    slow_ms: 2000,
    cert_check: false,
    kind: '',
    config: {},
  })

  await page.setViewportSize({ width: 360, height: 740 })
  await expect(page.locator('.sqa-bottomnav').getByRole('button', { name: 'Monitoring' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.goto(BASE, { waitUntil: 'load' })
  await expect(page.locator('.sqa-tile', { hasText: 'Monitoring' })).toContainText('Action needed')
})

test('monitoring: many checks can be filtered by state', async ({ page }) => {
  await pinEnglish(page)
  const data = await (await page.request.get(BASE + 'api/monitor')).json()
  const good = data.checks.find((c) => c.uuid === 'm1')
  const more = Array.from({ length: 20 }, (_, i) => ({ ...good, uuid: 'x' + i, name: 'Page ' + i, path: '/page-with-a-long-address-' + i }))
  await page.route(/\/api\/monitor(\?.*)?$/, (route) => route.fulfill({ json: { ...data, max: null, checks: [...data.checks, ...more] } }))
  await page.goto(BASE + 'monitoring', { waitUntil: 'load' })
  await expect(page.locator('.sqa-tile')).toHaveCount(23)
  await page.getByRole('group', { name: 'Filter by state' }).getByRole('button', { name: 'Act now 1' }).click()
  await expect(page.locator('.sqa-tile')).toHaveCount(1)
  await page.getByRole('button', { name: 'All 23' }).click()
  await page.setViewportSize({ width: 360, height: 740 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Moodle & WordPress tab: versions with a traffic light, and the pairing in the settings', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'monitoring', { waitUntil: 'load' })
  await page.getByRole('navigation', { name: 'Monitoring sections' }).getByRole('button', { name: 'Moodle & WordPress' }).click()
  await expect(page).toHaveURL(/\/monitoring\/moodle$/)
  await expect(page.locator('.sqa-verdict')).toHaveAttribute('data-state', 'down')
  const rows = page.locator('.sqa-version-row')
  await expect(rows.nth(0)).toContainText('New: 5.1.4')
  await expect(rows.nth(0)).toContainText('New major version')
  await expect(rows.nth(1)).toContainText('Attendance') // what needs a look comes first
  await expect(rows.nth(2)).toContainText('Not in the Moodle Marketplace')
  await expect(rows.nth(3)).toContainText('Up to date')
  await page.setViewportSize({ width: 360, height: 740 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  await page.getByRole('button', { name: /blog.example.com/ }).click()
  await expect(page.getByRole('heading', { name: 'Plugins and themes' })).toBeVisible()
  await expect(rows.nth(0)).toContainText('WordPress')
  await expect(rows.nth(1)).toContainText('New: 1.10')
  await expect(rows.nth(2)).toContainText('Not in the WordPress directory')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  await page.route('**/api/versions', (route) => route.fulfill({ json: { now: 1, sites: [] } }))
  await page.reload({ waitUntil: 'load' })
  await page.getByRole('button', { name: 'Pair a website' }).click()
  const box = page.getByRole('region', { name: 'Pairing with Moodle or WordPress' })
  await expect(box).toContainText('Moodle paired since')
  await box.getByLabel('Domain').fill('https://new.example.com/course/')
  const sent = page.waitForRequest('**/api/pairing/create')
  await box.getByRole('button', { name: 'Create pairing code' }).click()
  expect((await sent).postDataJSON()).toEqual({ domain: 'new.example.com' })
  await expect(box.getByLabel('Pairing code')).toHaveValue('code-shown-once')
  await expect(box.getByLabel('Dashboard address')).toHaveValue('https://dash.example.com')
  await expect(box.getByRole('link', { name: 'Moodle' })).toHaveAttribute('href', 'https://new.example.com/admin/settings.php?section=local_testballoon')
  // As soon as the website has paired, the page says so and leads to the tests.
  const now = Math.floor(Date.now() / 1000)
  await page.route('**/api/pairing', (route) =>
    route.fulfill({
      json: {
        choices: {},
        domains: [],
        add: true,
        url: '',
        pairings: [{ domain: 'new.example.com', app: 'moodle', since: now, synced: now, settings: {}, applied: true }],
      },
    }),
  )
  await expect(box.getByText('new.example.com is paired')).toBeVisible({ timeout: 8000 })
  await expect(box.getByRole('link', { name: 'To the tests' })).toHaveAttribute('href', /\/qa$/)
  await box.getByRole('button', { name: 'Unpair' }).click()
  await box.getByRole('button', { name: 'Really unpair?' }).click()
  await expect(box.getByLabel('Pairing code')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('notices by e-mail: from the monitoring to the settings, add an address', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'monitoring', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Set up mails for outages' }).click()
  await expect(page).toHaveURL(/\/settings$/)
  const box = page.getByRole('region', { name: 'Notices by e-mail' })
  await expect(box).toContainText('ops@example.com Confirmed')
  await box.getByLabel('E-mail address').fill('new@example.com')
  const sent = page.waitForRequest('**/api/notify/add')
  await box.getByRole('button', { name: 'Add' }).click()
  expect((await sent).postDataJSON()).toEqual({ email: 'new@example.com', lang: 'en' })
  await expect(box.getByRole('status')).toContainText('confirmation link')
  // The server says what is missing; then there is no form. A managed dashboard has no mail server to set.
  await page.route('**/api/notify/settings', (route) =>
    route.fulfill({ json: { recipients: [], log: [], max: 5, missing: 'account_unavailable', tests: true, server: null } }),
  )
  await page.reload({ waitUntil: 'load' })
  await box.getByRole('button', { name: 'Notices by e-mail' }).click()
  await expect(box).toContainText('Mails cannot be sent right now')
  await expect(box.getByLabel('E-mail address')).toHaveCount(0)
  await expect(box.getByText('Mail server')).toHaveCount(0)
})

test('mail server: values from .env, own ones, test mail with a clear error', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'settings', { waitUntil: 'load' })
  const box = page.getByRole('region', { name: 'Notices by e-mail' })
  const head = box.getByRole('button', { name: 'Notices by e-mail' })
  await expect(head).toContainText('Connected') // seen without opening the card
  await expect(head).toHaveAttribute('aria-expanded', 'false')
  await head.click()
  await expect(box.locator('summary').first()).toContainText('Connected')
  await box.getByText('Mail server: mail.example.com').click()
  await expect(box).toContainText('come from .env')
  await expect(box.getByLabel('Password')).toHaveAttribute('placeholder', 'leave blank to keep')
  await box.getByLabel('Encryption').selectOption('tls')
  await expect(box.getByLabel('Port')).toHaveValue('465')
  await expect(box).toContainText('enter the password again')
  await box.getByLabel('Password').fill('secret')
  await box.getByLabel('Test mail to').fill('me@example.com')
  const tested = page.waitForRequest('**/api/notify/server/test')
  await box.getByRole('button', { name: 'Send test mail' }).click()
  const typed = { host: 'mail.example.com', port: '465', security: 'tls', user: 'dash', password: 'secret', from: 'dash@example.com' }
  expect((await tested).postDataJSON()).toEqual({ ...typed, to: 'me@example.com', lang: 'en' })
  const status = box.getByRole('status', { name: 'Mail server' })
  await expect(status).toContainText('accepted the test mail')
  await page.route('**/api/notify/server/test', (route) => route.fulfill({ json: { status: 'failed', reason: 'mail_login' } }))
  await box.getByRole('button', { name: 'Send test mail' }).click()
  await expect(status).toContainText('rejects the sign-in')
  const saved = page.waitForRequest('**/api/notify/server')
  await box.getByRole('button', { name: 'Save' }).click()
  expect((await saved).postDataJSON()).toEqual(typed)
  await expect(status).toContainText('Saved')
  await expect(box.getByLabel('Password')).toHaveValue('')
  // Nothing set up yet: the form is open.
  await page.route('**/api/notify/settings', (route) =>
    route.fulfill({
      json: {
        recipients: [],
        log: [],
        max: 5,
        missing: 'smtp_missing',
        tests: false,
        server: { host: '', port: '', security: '', user: '', from: '', has_password: false, source: '' },
      },
    }),
  )
  await page.route('**/api/notify/server', (route) => route.fulfill({ json: { status: 'invalid', errors: { host: 'required' } } }))
  await page.reload({ waitUntil: 'load' })
  await head.click()
  await expect(box).toContainText('A mail server is missing')
  await expect(box.getByLabel('Port')).toHaveValue('587')
  await expect(box.getByLabel('Server', { exact: true })).toHaveAttribute('placeholder', 'smtp.example.com')
  await box.getByRole('button', { name: 'Save' }).click()
  await expect(box).toContainText('Required')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Enterprise installation without a license: the footer says so and leads to the license', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      json: { ...(await response.json()), managed: false, auth: 'local', control: false, runner: true, edition: 'os', unlicensed: true },
    })
  })
  await page.goto(BASE, { waitUntil: 'load' })
  const footer = page.locator('.sqa-footer')
  await expect(page.locator('.sqa-edition')).toHaveText(/^Enterprise, no license \S+/)
  await expect(footer.getByRole('link', { name: /^Enterprise is coming/ })).toHaveCount(0)
  await footer.getByRole('button', { name: 'Enter license' }).click()
  await expect(page).toHaveURL(/\/settings$/)
})

test('an account with rights in two areas sees only those, and buttons only where it may start', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        managed: false,
        auth: 'local',
        control: false,
        runner: true,
        access: { admin: false, areas: { smoke: 'execute', accessibility: 'read' } },
      },
    })
  })
  await page.goto(BASE, { waitUntil: 'load' })
  const sidebar = page.locator('.sqa-sidenav')
  await expect(sidebar.getByRole('button', { name: 'Load test', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Run full suite' })).toHaveCount(0)
  await sidebar.getByRole('button', { name: 'Accessibility', exact: true }).click()
  await expect(page.locator('.sqa-run-row').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Set up test' })).toHaveCount(0)
  await openRowMenu(page.locator('.sqa-run-row').first())
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Hide', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await sidebar.getByRole('button', { name: 'QA', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Set up test' })).toBeVisible()
  // Saved tests: start and export, changing them is for admins.
  await sidebar.getByRole('button', { name: 'Tests', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Run — Login flow' })).toBeVisible()
  await openRowMenu(page.getByRole('row', { name: /Login flow/ }))
  await expect(page.locator('.sqa-action-menu').getByRole('button')).toHaveText(['Export'])
  for (const name of ['Add test', 'Upload file', 'Paste code']) await expect(page.getByRole('button', { name })).toHaveCount(0)
  // The address of a settings page leads to the overview, and nothing asks for settings that only admins get.
  const asked = []
  page.on('request', (r) => asked.push(new URL(r.url()).pathname))
  await page.goto(BASE + 'settings', { waitUntil: 'networkidle' })
  await expect(page).toHaveURL(BASE)
  expect(asked).not.toContain('/api/notify/settings')
})

test('open source: pages and one account for the tests, and what the paired website does', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      json: { ...(await response.json()), managed: false, auth: 'local', control: false, runner: true, edition: 'os', plugins: [], features: [] },
    })
  })
  await page.route('**/api/target/list', (route) => route.fulfill({ json: { targets: [{ domain: 'app.example.com', verified_at: '2026-12-01T00:00:00Z' }] } }))
  await page.goto(BASE + 'domains', { waitUntil: 'load' })
  const website = page.getByRole('region', { name: 'app.example.com' })
  await expect(website).toContainText('2 of 2 pages are checked')
  await website.getByRole('button', { name: 'Pages: app.example.com' }).click()
  await expect(page).toHaveURL(/\/domains#app\.example\.com$/)
  const box = page.getByRole('region', { name: 'Pages for the tests' })
  await expect(box).toContainText('2 of 2 pages are checked') // the start page always belongs to it
  await expect(box.getByRole('switch', { name: 'Check: Start page, /' })).toBeDisabled()
  await box.getByLabel('Add pages').fill('/shop\nhttp://bad.example/')
  const sent = page.waitForRequest('**/api/pages/add')
  await box.getByRole('button', { name: 'Add', exact: true }).click()
  expect((await sent).postDataJSON()).toEqual({ text: '/shop\nhttp://bad.example/', domain: 'app.example.com' })
  await expect(box).toContainText('http://bad.example/')
  await expect(box.getByLabel('Add pages')).toHaveValue('http://bad.example/') // to be corrected
  await box.getByRole('button', { name: 'Hide this note' }).click()
  await expect(box).not.toContainText('Enterprise checks more')
  await page.setViewportSize({ width: 360, height: 740 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.reload({ waitUntil: 'load' }) // the address keeps the website
  await expect(box).toBeVisible()
  await page.getByRole('button', { name: 'All domains' }).click()
  await expect(website).toBeVisible()
  await page.goBack()
  await expect(box).toBeVisible()

  await page.goto(BASE + 'settings', { waitUntil: 'load' })
  const accounts = page.getByRole('region', { name: 'Test accounts' })
  await accounts.getByRole('button', { name: 'Test accounts' }).click()
  await expect(box).toHaveCount(0) // moved to the domains
  await accounts.getByText('How to test courses').click()
  await expect(accounts.locator('ol li')).toHaveCount(4)
  await expect(accounts.getByRole('button', { name: 'Save', exact: true })).toBeDisabled() // the one account is there

  // The start dialogs offer the entered pages.
  await page.goto(BASE + 'accessibility', { waitUntil: 'load' })
  await expect(page.locator('.sqa-run-row').first()).toBeVisible()
  await page.getByRole('button', { name: 'Set up test' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Also check the entered pages (1)').uncheck() // on by default
  let start = page.waitForRequest('**/api/run/start')
  await dialog.getByRole('button', { name: 'Start', exact: false }).click()
  expect((await start).postDataJSON()).toEqual({ kind: 'accessibility', target_url: 'https://app.example.com/', pages: false })
  await page.goto(BASE + 'qa', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Set up test' }).click()
  await dialog.getByRole('radio', { name: /^Page list/ }).check()
  start = page.waitForRequest('**/api/run/start')
  await dialog.getByRole('button', { name: 'Start', exact: false }).click()
  expect((await start).postDataJSON()).toEqual({ kind: 'qa', target_url: 'https://app.example.com/', suite: 'pages' })
  await page.reload({ waitUntil: 'load' })
  await page.getByRole('button', { name: 'Set up test' }).click()
  await dialog.getByRole('radio', { name: /^Page list/ }).check()
  await dialog.getByLabel('With screenshots').uncheck()
  await expect(dialog).toContainText('This only checks whether the pages load')
  start = page.waitForRequest('**/api/run/start')
  await dialog.getByRole('button', { name: 'Start', exact: false }).click()
  expect((await start).postDataJSON()).toEqual({ kind: 'qa', target_url: 'https://app.example.com/', suite: 'pages', shots: false })
})

test('settings: every card closes, a failed connection is red when closed, the search hides the rest', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/ai/connection', (route) =>
    route.fulfill({
      json: { providers: { openai: '' }, connection: { provider: 'openai', address: '', model: 'm', has_key: true, works: false, failed: true } },
    }),
  )
  await page.route('**/api/pairing', (route) =>
    route.fulfill({
      json: {
        choices: {},
        domains: [],
        url: '',
        pairings: [{ domain: 'app.example.com', app: 'moodle', since: 1760000000, synced: 1760000000, settings: null, applied: true }],
      },
    }),
  )
  await page.goto(BASE + 'settings', { waitUntil: 'load' })
  const cards = page.locator('.sqa-content .sqa-card')
  const heads = page.locator('.sqa-content .sqa-card > h3 > .sqa-card-header')
  const ai = page.getByRole('button', { name: 'AI provider' })
  const pairing = page.getByRole('button', { name: 'Pairing with Moodle or WordPress' })
  await expect(ai).toContainText('No connection')
  await expect(pairing).toContainText('No connection')
  await expect(ai.locator('.sqa-light--down')).toBeVisible()
  await page.waitForLoadState('networkidle') // cards that load bring their header later
  const count = await cards.count()
  await expect(heads).toHaveCount(count)
  for (let i = 0; i < count; i += 1) {
    await expect(heads.nth(i)).toHaveAttribute('aria-expanded', 'false')
    await heads.nth(i).click()
    await expect(cards.nth(i).locator('> .sqa-card-body')).toBeVisible()
    await heads.nth(i).click()
    await expect(cards.nth(i).locator('> .sqa-card-body')).toBeHidden()
  }
  // Closing keeps what was typed.
  const notices = page.getByRole('region', { name: 'Notices by e-mail' })
  const head = notices.getByRole('button', { name: 'Notices by e-mail' })
  await head.click()
  await notices.getByLabel('E-mail address').fill('new@example.com')
  await head.click()
  await head.click()
  await expect(notices.getByLabel('E-mail address')).toHaveValue('new@example.com')

  // Four groups; one without a match goes with its heading.
  const groups = ['Website and tests', 'Notices and AI', 'Display and reports', 'Dashboard and access']
  for (const name of groups) await expect(page.getByRole('heading', { level: 2, name, exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: groups[2] }).getByRole('button', { name: 'Time zone' })).toContainText('all times in the dashboard')

  const search = page.getByRole('searchbox', { name: 'Search settings' })
  for (const word of ['email', 'E-Mail', 'mail']) {
    await search.fill(word)
    await expect(page.getByRole('heading', { level: 2, name: groups[1], exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: groups[2], exact: true })).toBeHidden()
    await expect(notices).toBeVisible()
    await expect(ai).toBeHidden()
    await expect(pairing).toBeHidden()
  }
  await search.fill('xyz')
  await expect(page.getByText('No matching setting found.')).toBeVisible()
  await search.fill('')
  await expect(ai).toBeVisible()
  await page.setViewportSize({ width: 360, height: 740 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('load test engine: the license key is entered in the settings, a refused one is explained, the stored one is not shown', async ({ page }) => {
  await page.goto(BASE + 'settings', { waitUntil: 'load' })
  const card = page.locator('.sqa-card', { hasText: 'TestBalloon Turbine' })
  await card.getByRole('button', { name: 'TestBalloon Turbine' }).click()
  await expect(card.getByText('under "Licenses"')).toBeVisible()
  await expect(card.getByRole('link', { name: 'Request access' })).toHaveAttribute('href', 'https://app.testballoon.com/my/?lang=en')
  if (process.env.SHOTS) await card.screenshot({ path: `${process.env.SHOTS}/access.png` })
  await expect(card.getByLabel('Address')).toHaveValue('https://engine.testballoon.com')
  await expect(card.getByRole('button', { name: 'Save and test' })).toBeDisabled()
  await page.route('**/api/engine/save', (route) => route.fulfill({ status: 400, json: { error: 'bad_token' } }))
  await card.getByLabel('License key').fill('abc')
  await card.getByRole('button', { name: 'Save and test' }).click()
  await expect(card.getByRole('status')).toContainText('not a valid license key')
  await page.route('**/api/engine/save', (route) =>
    route.fulfill({
      json: {
        url: 'https://engine.testballoon.com',
        connected: true,
        unreadable: false,
        zones: ['nbg1'],
        minutes: 60,
        topup: 'https://app.example.com/buy',
        result: 'ok',
      },
    }),
  )
  await card.getByRole('button', { name: 'Save and test' }).click()
  await expect(card.getByRole('status')).toHaveText('The connection works.')
  await expect(card.getByText('Available to this account: Nuremberg')).toBeVisible()
  await expect(card.getByRole('link', { name: 'Top up minutes' })).toHaveAttribute('href', 'https://app.example.com/buy')
  await expect(card.getByText('Connected', { exact: true })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Disconnect' })).toBeVisible()
  await expect(card.getByRole('link', { name: 'Request access' })).toHaveCount(0)
  await expect(card.getByLabel('License key')).toHaveCount(0) // the form comes back on demand
  await card.getByRole('button', { name: 'Change access' }).click()
  await expect(card.getByLabel('License key')).toHaveValue('')
  await card.getByRole('button', { name: 'Cancel' }).click()
  const other = await page.getByRole('region', { name: 'Time zone' }).boundingBox()
  expect((await card.boundingBox()).width).toBe(other.width) // as wide as the other cards
  // Stored but refused: seen without opening the card.
  await page.route('**/api/engine', (route) =>
    route.fulfill({ json: { available: true, url: 'https://engine.testballoon.com', connected: true, unreadable: false, result: 'refused' } }),
  )
  await page.reload({ waitUntil: 'load' })
  await expect(card.getByText('No connection', { exact: true })).toBeVisible()
  await expect(card.getByText('Connected', { exact: true })).toHaveCount(0)
  await page.route('**/api/engine', (route) => route.fulfill({ json: { available: false } }))
  await page.reload({ waitUntil: 'load' })
  await expect(page.locator('.sqa-card').first()).toBeVisible()
  await expect(page.getByText('TestBalloon Turbine')).toHaveCount(0)
})

test('with several domains: every start dialog takes the one chosen on the page and offers no other', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: true } })
  })
  await page.route('**/api/sqa-targets', (route) =>
    route.fulfill({
      json: {
        status: 'ok',
        targets: [
          { uuid: 't1', domain: 'app.example.com', label: '' },
          { uuid: 't2', domain: 'blog.example.com', label: 'Blog' },
        ],
      },
    }),
  )
  const read = []
  await page.route('**/api/sqa-config/read', (route) => {
    read.push(route.request().postDataJSON().target_uuid || '')
    return route.fulfill({ json: { config: { threads: 10, rampup: 10, duration: 60 }, meta: {} } })
  })
  await page.route('**/api/load/zones', (route) => route.fulfill({ json: { zones: [{ zone: 'nbg1', ready: true }] } }))
  const sent = []
  await page.route('**/api/run/start', (route) => {
    const { kind, target_uuid: uuid } = route.request().postDataJSON()
    sent.push([kind, uuid || ''])
    return route.fulfill({ json: { status: 'rejected', reason: 'duplicate' } })
  })
  await websites(page, 'app.example.com', 'blog.example.com')
  const dialog = page.getByRole('dialog')
  for (const path of ['security', 'accessibility', 'seo', 'loadtest', 'qa']) {
    await page.goto(BASE + path, { waitUntil: 'load' })
    await page.locator('.sqa-site-button').click()
    await page.getByRole('option', { name: 'blog.example.com' }).click()
    await page.getByRole('button', { name: 'Set up test' }).click()
    await expect(dialog).toContainText('blog.example.com')
    await expect(dialog).not.toContainText('app.example.com')
    await expect(dialog.getByLabel('Domain')).toHaveCount(0)
    if (path === 'loadtest') await toStart(dialog)
    if (path === 'loadtest') await dialog.getByRole('checkbox', { name: /^I own this website/ }).check()
    await dialog.getByRole('button', { name: path === 'loadtest' ? 'Start load test' : 'Start run' }).click()
    await expect(dialog).toHaveCount(0)
  }
  await expect
    .poll(() => sent)
    .toEqual([
      ['security', 't2'],
      ['accessibility', 't2'],
      ['lighthouse', 't2'],
      ['performance', 't2'],
      ['qa', 't2'],
    ])
  expect(read).toContain('t2')
  // Each domain has its own settings, those of the main one are stored without a uuid.
  await page.goto(BASE + 'security/settings', { waitUntil: 'load' })
  await expect(page.getByLabel('Domain')).toHaveValue('t1')
  read.length = 0
  await page.getByLabel('Domain').selectOption('t2')
  await expect.poll(() => read).toContain('t2')
  read.length = 0
  await page.getByLabel('Domain').selectOption('t1')
  await expect.poll(() => read).toContain('')
  expect(read).not.toContain('t1')
})

test('SEO & speed over several pages: the weakest page first, one item per cause, the values of the start page named', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: true } })
  })
  await page.route('**/api/sqa-targets', (route) => route.fulfill({ json: { status: 'ok', targets: [{ uuid: 't1', domain: 'app.example.com', label: '' }] } }))
  const url = (path) => 'https://app.example.com/' + path
  const run = {
    id: 9,
    run_uuid: 'run-seo9',
    suite: 'lighthouse',
    status: 'passed',
    target: url(''),
    created_at: '2026-12-28T08:00:00Z',
    duration_ms: 290000,
    passed: 5,
    failed: 0,
    skipped: 0,
    origin: 'manual',
    hidden: false,
    kpis: {
      form_factor: 'mobile',
      scores: { performance: 92, seo: 100, 'best-practices': 96 },
      cwv: { lcp_ms: 2100, tbt_ms: 120, fcp_ms: 1500, si_ms: 2900, cls: 0.02 },
      crawl: { similar: 4, excluded: 7, depth: 2, truncated: true },
      pages: [
        { url: url('about'), scores: { performance: 95, seo: 100, 'best-practices': 96 } },
        { url: url('shop'), scores: { performance: 38, seo: 92, 'best-practices': 96 } },
        { url: url('contact'), scores: { performance: 71, seo: 100, 'best-practices': 96 } },
        { url: url('imprint'), scores: { performance: 97, seo: 66, 'best-practices': 100 } },
      ],
    },
  }
  const finding = (id, path, audit, detail) => ({
    id,
    run_uuid: run.run_uuid,
    tool: 'lighthouse',
    severity: 'low',
    hidden: false,
    name: detail,
    url: url(path),
    reference: 'audit:' + audit,
    detail,
  })
  await page.route(/\/api\/(qa-runs|trend)\?.*suite=lighthouse/, (route) => route.fulfill({ json: [run] }))
  await page.route('**/api/compare?*', (route) => route.fulfill({ json: { runs: [run] } }))
  await page.route(/\/api\/findings\?.*run-seo9/, (route) =>
    route.fulfill({
      json: [
        finding(1, 'shop', 'image-delivery-insight', 'Improve image delivery (save ~2400ms, ~1850KB)'),
        finding(2, 'contact', 'image-delivery-insight', 'Improve image delivery (save ~700ms, ~300KB)'),
        finding(3, 'imprint', 'is-crawlable', 'Page is blocked from indexing'),
      ],
    }),
  )
  await page.route('**/api/sqa-config/read', (route) =>
    route.fulfill({ json: { config: { target_domain: 'app.example.com', max_pages: null, max_depth: 2 }, meta: { max_pages: 200 } } }),
  )
  await page.route('**/api/pages', (route) =>
    route.fulfill({ json: { pages: [], domains: ['app.example.com'], finds: true, exclude: { 'app.example.com': ['/old/*'] } } }),
  )
  await page.goto(BASE + 'seo/runs/run-seo9', { waitUntil: 'load' })
  await expect(page.locator('.sqa-last')).toContainText('You should act on 1 of 5 pages')
  await expect(page.locator('[data-part="tested"]')).toContainText('Weakest: /shop, Loading speed 38 of 100.')
  await expect(page.locator('[data-part="tested"]')).toContainText('5 pages on a simulated phone')
  await expect(page.locator('[data-part="tested"]')).toContainText(
    '4 pages built alike were left out. 7 pages are left out by your exclusions. The test went up to 2 levels deep',
  )
  const rows = page.locator('.sqa-checks tbody tr')
  await expect(rows).toHaveCount(5)
  await expect(rows.first()).toContainText('app.example.com/shop')
  await expect(page.getByText('Figures of the start page')).toBeVisible()
  await expect(page.locator('.sqa-result').getByText('Images are too large')).toHaveCount(1)
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/seo.png', fullPage: true })
  await page.getByRole('button', { name: 'All runs' }).click()
  await page.getByRole('button', { name: 'Set up test' }).click()
  await expect(page.getByRole('dialog')).toContainText('Up to 10 pages are checked')
  await expect(page.getByRole('dialog')).toContainText('up to 5 min. The test goes 2 links deep at most. Left out: /old/*.')
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/start.png' })
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/phone.png', fullPage: true })
})

test('accessibility over many pages: one part of the website at a time', async ({ page }) => {
  await pinEnglish(page)
  const run = {
    id: 10,
    run_uuid: 'run-many',
    suite: 'accessibility',
    status: 'cancelled',
    target: 'https://app.example.com/',
    created_at: '2026-12-28T08:00:00Z',
    duration_ms: 90000,
    passed: 1,
    failed: 0,
    skipped: 0,
    origin: 'manual',
    hidden: false,
    kpis: {
      severity_counts: { critical: 0, high: 0, medium: 2, low: 0 },
      findings_total: 2,
      crawl: {
        similar: 0,
        truncated: true,
        stopped: true,
        pages: { checked: 32, total: 50 },
        unopened: {
          closed: 1,
          error: 1,
          links: [
            { url: 'https://app.example.com/my', state: 'closed' },
            { url: 'https://app.example.com/<b>gone', state: 'error', status: 404 },
          ],
        },
      },
    },
  }
  const url = (path) => 'https://app.example.com/' + path
  const checks = [...Array.from({ length: 30 }, (_, i) => url('blog/' + i)), url('shop/1'), url('shop/2')].map((u) => ({
    name: '',
    url: u,
    role: '',
    state: 'ok',
    rules: 20,
  }))
  await page.route(/\/api\/(qa-runs|trend)\?.*suite=accessibility/, (route) => route.fulfill({ json: [run] }))
  await page.route('**/api/compare?*', (route) => route.fulfill({ json: { runs: [run] } }))
  await page.route(/\/api\/checks\?.*run-many/, (route) => route.fulfill({ json: { checks } }))
  await page.route(/\/api\/findings\?.*run-many/, (route) =>
    route.fulfill({
      json: [1, 2].map((id) => ({
        id,
        run_uuid: run.run_uuid,
        tool: 'axe',
        severity: 'medium',
        hidden: false,
        name: 'color-contrast',
        url: url('shop/' + id),
        reference: '',
        detail: '',
      })),
    }),
  )
  await page.goto(BASE + 'accessibility/runs/run-many', { waitUntil: 'load' })
  await expect(page.locator('[data-part="tested"]')).toContainText('The run was stopped early, the result only covers the pages checked')
  await expect(page.locator('.sqa-last h2')).toHaveText('Stopped: 32 of 50 pages checked')
  const part = page.getByLabel('Part of the website')
  await expect(part.locator('option').nth(1)).toHaveText('/shop: 2 pages, 2 of them need work')
  await part.selectOption('/shop')
  await expect(page.locator('.sqa-checks tbody tr')).toHaveCount(2)
  const left = page.locator('[data-part="unopened"]')
  await expect(left.locator('summary')).toHaveText('2 links were not checked (not reachable: 1, sign-in needed: 1)')
  await left.locator('summary').click()
  await expect(left.locator('li').first()).toHaveText('app.example.com/<b>gone · Page not found')
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/many.png', fullPage: true })
})

test('settings: pages per run, and what the open source edition checks', async ({ page }) => {
  await pinEnglish(page)
  let most = 200
  let sent
  let excluded
  await page.route('**/api/sqa-config/read', (route) => route.fulfill({ json: { config: {}, meta: { max_pages: most } } }))
  await page.route('**/api/sqa-config/write', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'ok' } })
  })
  await page.route('**/api/pages', (route) =>
    route.fulfill({
      json: { pages: [], domains: ['app.example.com', 'b.example.com'], finds: true, exclude: { 'app.example.com': [], 'b.example.com': ['/x'] } },
    }),
  )
  await page.route('**/api/pages/exclude', (route) => {
    excluded = route.request().postDataJSON()
    return route.fulfill({ json: { status: 'ok', exclude: ['/old/*'], refused: ['/*'] } })
  })
  await page.goto(BASE + 'accessibility/settings', { waitUntil: 'load' })
  const field = page.getByLabel('Pages per run')
  await expect(field).toHaveValue('20')
  await expect(page.getByText('Takes up to 4 min.')).toBeVisible()
  await field.fill('201')
  await expect(page.getByText('1 to 200 pages are possible.')).toBeVisible()
  await field.fill('120')
  await expect(page.getByText('Takes up to 20 min.')).toBeVisible()
  await page.getByLabel('Levels from the start page').selectOption('3')
  await page.getByRole('button', { name: 'Save', exact: true }).first().click()
  await expect(page.getByText('Saved ✓')).toBeVisible()
  expect([sent.kind, sent.config.max_pages, sent.config.max_depth]).toEqual(['accessibility', 120, 3])
  await page.getByLabel('Exclude pages').fill('/old/*\n/*')
  await page.getByRole('button', { name: 'Save exclusions' }).click()
  await expect(page.getByText('Not saved: /*')).toBeVisible()
  expect(excluded).toEqual({ domain: 'app.example.com', text: '/old/*\n/*' })
  await expect(page.getByLabel('Exclude pages')).toHaveValue('/old/*\n/*') // the refused one to be corrected
  await page.getByLabel('Domain of the exclusions').selectOption('b.example.com')
  await expect(page.getByLabel('Exclude pages')).toHaveValue('/x')
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/settings.png', fullPage: true })
  most = 50
  await page.reload({ waitUntil: 'load' })
  await field.fill('51')
  await expect(page.getByText('1 to 50 pages are possible.')).toBeVisible()
})

const PAGE_LIST = {
  domains: ['app.example.com'],
  pages: [
    { url: 'https://app.example.com/shop', domain: 'app.example.com' },
    { url: 'https://other.example/x', domain: 'other.example' },
  ],
  found: [
    { url: 'https://app.example.com/contact', domain: 'app.example.com' },
    { url: 'https://app.example.com/imprint', domain: 'app.example.com' },
  ],
}

test('pages for the tests: one list per website with switches, search and filters', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: false, auth: 'local', control: false, runner: true } })
  })
  const at = (path, domain = 'app.example.com') => ({ url: `https://${domain}${path}`, domain })
  const list = {
    domains: ['app.example.com', 'b.example.com'],
    pages: [at('/shop/1'), at('/shop/2'), at('/only-b', 'b.example.com')],
    off: [at('/imprint')],
    found: [...Array.from({ length: 30 }, (_, i) => at('/blog/' + (i + 1))), { ...at('/course/view.php?id=2'), login: true }],
    titles: { 'https://app.example.com/course/view.php?id=2': 'Chemistry <b>1' },
    finds: true,
    exclude: { 'app.example.com': ['/old/*'], 'b.example.com': [] },
  }
  const sent = []
  await page.route('**/api/pages', (route) => route.fulfill({ json: list }))
  await page.route('**/api/pages/remove', (route) => {
    const { urls } = route.request().postDataJSON()
    sent.push(urls)
    for (const key of ['pages', 'off', 'found']) list[key] = list[key].filter((p) => !urls.includes(p.url))
    return route.fulfill({ json: { status: 'ok', removed: urls.length } })
  })
  await page.route('**/api/pages/active', (route) => {
    const { urls, active } = route.request().postDataJSON()
    sent.push([urls.length, active])
    const all = [...list.pages, ...list.off, ...list.found]
    const hit = all.filter((p) => urls.includes(p.url))
    for (const key of ['pages', 'off', 'found']) list[key] = list[key].filter((p) => !urls.includes(p.url))
    list[active ? 'pages' : 'off'].push(...hit)
    return route.fulfill({ json: { status: 'ok', changed: hit.length } })
  })
  await controlPlugin(page) // its domains page has the list below, one website at a time
  await page.goto(BASE + 'domains', { waitUntil: 'load' })
  const box = page.getByRole('region', { name: 'Pages for the tests' })
  const rows = box.getByRole('switch')
  await expect(box).toContainText('3 of 35 pages are checked')
  await expect(rows).toHaveCount(25) // one page of the list
  await expect(rows.first()).toBeDisabled()
  if (process.env.SHOTS) await box.screenshot({ path: process.env.SHOTS + '/pages.png' })

  // The search also finds titles, a title is text.
  const search = box.getByRole('searchbox')
  await search.fill('chem')
  await expect(rows).toHaveCount(1)
  await expect(box).toContainText('Chemistry <b>1')
  await expect(box).toContainText('Found after signing in')
  await rows.first().check()
  await expect(box).toContainText('4 of 35 pages are checked')
  expect(sent.at(-1)).toEqual([1, true])

  // A part of the website at once, over all pages of the list.
  await box.getByRole('button', { name: 'Reset filters' }).click()
  await box.getByLabel('Part of the website').selectOption('/blog')
  await expect(box).toContainText('Matches: 30')
  if (process.env.SHOTS) await box.screenshot({ path: process.env.SHOTS + '/pages-filter.png' })
  await box.getByLabel('Select all (30)').check()
  await box.getByRole('button', { name: 'Switch on' }).click()
  await expect(box).toContainText('34 of 35 pages are checked')
  expect(sent.at(-1)).toEqual([30, true])
  await expect(box.getByLabel('Select all (30)')).not.toBeChecked()
  await box.getByRole('button', { name: 'Reset filters' }).click()
  await box.getByRole('button', { name: 'Not checked 1' }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).not.toBeChecked()
  await search.fill('nothing like it')
  await expect(box).toContainText('No page matches.')
  await page.setViewportSize({ width: 360, height: 740 })
  await box.getByRole('button', { name: 'Reset filters' }).click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  if (process.env.SHOTS) await box.screenshot({ path: process.env.SHOTS + '/pages-phone.png' })

  // Marked pages are removed together, after one question; only those in view count.
  await search.fill('shop')
  await box.getByLabel('Select: /shop/1').check()
  await search.fill('')
  await box.getByLabel('Part of the website').selectOption('/blog')
  await expect(box.getByLabel('Select all (30)')).not.toBeChecked()
  await box.getByLabel('Select: /blog/1', { exact: true }).check()
  await box.getByLabel('Select: /blog/2', { exact: true }).check()
  await expect(box).toContainText('2 of 30 selected')
  await box.getByRole('button', { name: 'Remove', exact: true }).click()
  if (process.env.SHOTS) await box.screenshot({ path: process.env.SHOTS + '/pages-marked-phone.png' })
  await box.getByRole('button', { name: 'Really remove? (2)' }).click()
  await expect(box).toContainText('Removed: 2.')
  expect(sent.at(-1)).toEqual(['https://app.example.com/blog/1', 'https://app.example.com/blog/2'])
  await expect(box).toContainText('32 of 33 pages are checked')

  // The other website has its own list and exclusions.
  await expect(box.getByText('Excluded paths (1)')).toBeVisible()
  await box.getByLabel('Website', { exact: true }).selectOption('b.example.com')
  await expect(rows).toHaveCount(2)
  await expect(box.getByText('Excluded paths (0)')).toBeVisible()
  await expect(search).toHaveCount(0) // a short list needs none
})

test('pages for the tests, hosted: a plugin gets the website of the list, not the one in view', async ({ page }) => {
  await pinEnglish(page)
  const domains = ['app.example.com', 'b.example.com']
  await page.route('**/api/sqa-targets', (route) =>
    route.fulfill({ json: { status: 'ok', targets: domains.map((domain, i) => ({ uuid: 't' + (i + 1), domain, label: '' })) } }),
  )
  await page.route('**/api/pages', (route) => route.fulfill({ json: { domains, pages: [], off: [], found: [], titles: {}, exclude: {} } }))
  await controlPlugin(page) // its domains page has the list below, one website at a time
  await page.goto(BASE + 'domains', { waitUntil: 'load' })
  const box = page.getByRole('region', { name: 'Pages for the tests' })
  await expect(box).toContainText('Example pages app.example.com t1')
  await box.getByLabel('Website', { exact: true }).selectOption('b.example.com')
  await expect(box).toContainText('Example pages b.example.com t2')
})

test('monitoring: a page is chosen from the list', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/pages', (route) => route.fulfill({ json: PAGE_LIST }))
  await page.goto(BASE + 'monitoring', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Add check' }).click()
  await page.getByLabel('Choose a page').selectOption('/imprint')
  await expect(page.getByLabel('Page', { exact: true })).toHaveValue('/imprint')
  await expect(page.getByLabel('Choose a page').locator('option')).toHaveText(['/', '/shop', '/contact', '/imprint'])
})

for (const cloud of [true, false]) {
  test(`load test: a page is chosen from the list, another page has to be confirmed again (${cloud ? 'our zones' : 'own runner'})`, async ({ page }) => {
    await pinEnglish(page)
    await page.route('**/api/config', async (route) => {
      const response = await route.fetch()
      const own = { managed: false, auth: 'local', control: false, runner: true }
      await route.fulfill({ response, json: { ...(await response.json()), ...(cloud ? { managed: true } : own) } })
    })
    await page.route('**/api/target/list', (route) =>
      route.fulfill({ json: { targets: [{ domain: 'app.example.com', verified_at: '2026-12-01T00:00:00Z' }] } }),
    )
    await page.route('**/api/sqa-config/read', (route) =>
      route.fulfill({ json: { config: { target_domain: 'app.example.com', threads: 10, rampup: 10, duration: 60 }, meta: {} } }),
    )
    await page.route('**/api/load/zones', (route) => route.fulfill({ json: { zones: cloud ? [{ zone: 'nbg1', ready: true }] : [] } }))
    await page.route('**/api/pages', (route) => route.fulfill({ json: PAGE_LIST }))
    let sent
    await page.route('**/api/run/start', (route) => {
      sent = route.request().postDataJSON()
      return route.fulfill({ json: { status: 'rejected', reason: 'duplicate' } })
    })
    await page.goto(BASE + 'loadtest', { waitUntil: 'load' })
    await page.getByRole('button', { name: 'Set up test' }).click()
    const dialog = page.getByRole('dialog')
    const start = dialog.getByRole('button', { name: 'Start load test' })
    const agree = dialog.getByRole('checkbox', { name: /^I own this website/ })
    const pick = dialog.getByLabel('Choose a page')
    await expect(pick).toHaveValue('/') // nothing is taken over by itself
    await toStart(dialog)
    await agree.check()
    await expect(start).toBeEnabled()
    await dialog.getByRole('button', { name: 'Test', exact: true }).click()
    await pick.selectOption('/contact')
    await toStart(dialog)
    await expect(agree).not.toBeChecked()
    await expect(start).toBeDisabled()
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/load-${cloud}.png` })
    await agree.check()
    await start.click()
    await expect.poll(() => sent && (cloud ? sent.load.path : sent.target_url)).toBe(cloud ? '/contact' : 'https://app.example.com/contact')
  })
}

test('runs: delete one that failed, then several, and the record of them', async ({ page }) => {
  const sent = []
  let ended = [
    { task_uuid: 'run-broken', kind: 'accessibility', status: 'failed', created: '2026-09-30T09:00:00Z', error_code: 'timeout' },
    { task_uuid: 'run-far', kind: 'accessibility', status: 'failed', created: '2026-09-28T09:00:00Z', error_code: 'timeout', fixed: true },
  ]
  await page.route('**/api/run/list', (route) => route.fulfill({ json: { runs: ended } }))
  await page.route('**/api/run/delete', (route) => {
    const body = route.request().postDataJSON()
    sent.push(body)
    if (body.confirm) ended = ended.filter((r) => !body.runs.includes(r.task_uuid))
    return route.fulfill({
      json: {
        status: 'ok',
        result: body.confirm ? { deleted: body.runs.length, open: 0 } : { runs: body.runs.length, open: 0, compares: 1, stays: body.runs.length > 1 ? 7 : 0 },
      },
    })
  })
  await page.route('**/api/run/deleted', (route) =>
    route.fulfill({
      json: {
        status: 'ok',
        result: [
          {
            run_uuid: 'run-broken',
            suite: 'accessibility',
            test_name: '',
            target: 'https://app.example.com/',
            origin: 'manual',
            status: 'failed',
            passed: null,
            failed: null,
            created_at: '2026-09-30T09:00:00Z',
            duration_ms: 3000,
            deleted_by: 'admin@example.com',
            deleted_at: '2026-10-01T09:00:00Z',
          },
        ],
      },
    }),
  )
  await pinEnglish(page)
  await page.goto(BASE + 'accessibility', { waitUntil: 'load' })
  const list = page.locator('.sqa-run-list')
  const rows = list.locator('tbody tr.sqa-run-row')
  await expect(rows).toHaveCount(4)

  // The failed test without a result has its own menu; one that is not stored here has none.
  await expect(rows.nth(3).getByRole('button', { name: /^More/ })).toHaveCount(0)
  await rows.first().getByRole('button', { name: /^More/ }).click()
  await page.getByRole('button', { name: 'Delete …', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete runs' })
  await expect(dialog).toContainText('Delete this run for good?')
  await expect(dialog).toContainText('One saved comparison')
  await expect(dialog).not.toContainText('S3')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(sent).toEqual([{ runs: ['run-broken'] }])
  await rows.first().getByRole('button', { name: /^More/ }).click()
  await page.getByRole('button', { name: 'Delete …', exact: true }).click()
  await dialog.getByRole('button', { name: 'Delete for good' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(rows).toHaveCount(3)

  // Several at once: rows are chosen instead of opened.
  await page.getByRole('button', { name: 'More for the runs' }).click()
  await page.getByRole('button', { name: 'Delete several …' }).click()
  const bar = page.locator('[data-part="delete-bar"]')
  await expect(bar.getByRole('button', { name: 'Delete … (0)' })).toBeDisabled()
  await rows.first().click()
  await expect(bar.getByRole('button', { name: 'Delete … (1)' })).toBeEnabled()
  await bar.getByLabel('Select all (2)').check()
  await bar.getByRole('button', { name: 'Delete … (2)' }).click()
  await expect(dialog).toContainText('7 files are in your own S3 storage')
  await dialog.getByRole('button', { name: 'Delete for good' }).click()
  await expect(bar).toHaveCount(0)
  expect(sent.at(-1).runs.sort()).toEqual(['run-aaa', 'run-bbb'])
  expect(sent.at(-1).confirm).toBe(true)

  await page.getByRole('button', { name: 'Main menu' }).click()
  await page.locator('.sqa-menu-dropdown').getByRole('button', { name: 'Deleted runs' }).click()
  await expect(page).toHaveURL(/\/deleted-runs$/)
  await expect(page.locator('[data-part="deleted-runs"]')).toContainText('admin@example.com')
})

// The page of the earlier run closes, the new run gets its own address, and the two can be compared.
test('start again: the new run opens at its own address and is compared with the one before', async ({ page }) => {
  await pinEnglish(page)
  let ended = false
  const run = (n) => ({
    id: n,
    run_uuid: `own-${n}`,
    suite: 'custom',
    status: 'passed',
    target: 'https://app.example.com',
    choice: 'saved:s1',
    created_at: `2026-09-0${n}T08:00:00Z`,
    duration_ms: 1000,
    passed: 1,
    failed: 0,
    skipped: 0,
    origin: 'manual',
    hidden: false,
    kpis: {},
  })
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), managed: false, auth: 'local', control: false, runner: true } })
  })
  await page.route('**/api/qa-runs*', (route) => route.fulfill({ json: ended ? [run(2), run(1)] : [run(1)] }))
  await page.route('**/api/compare?*', (route) => route.fulfill({ json: { runs: route.request().url().includes('own-2') ? [run(2)] : [run(1)] } }))
  await page.route('**/api/run/start', (route) => route.fulfill({ json: { status: 'queued', task_uuid: 'own-2', kind: 'qa' } }))
  await page.route('**/api/run/list', (route) =>
    route.fulfill({ json: { runs: ended ? [] : [{ task_uuid: 'own-2', kind: 'qa', status: 'running', created: 1788300000 }] } }),
  )
  await page.route('**/api/run/status', (route) =>
    route.fulfill({ json: ended ? { task_status: 'succeeded', terminal: true, ok: true } : { task_status: 'running', terminal: false, ok: false } }),
  )
  await page.goto(BASE + 'qa/runs/own-1', { waitUntil: 'load' })
  const tile = page.locator('[data-part="last"]')
  await expect(tile.getByRole('button', { name: 'Compare with the previous run' })).toHaveCount(0) // nothing before it
  await tile.getByRole('button', { name: 'Start again' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Start run' }).click()
  await expect(page).toHaveURL(BASE + 'qa')
  const toast = page.locator('.sqa-toast')
  await expect(toast.getByRole('button', { name: 'Go to the run' })).toHaveClass(/btn-outline-success/)
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/toast.png` })
  ended = true
  await expect(page).toHaveURL(BASE + 'qa/runs/own-2', { timeout: 15_000 })
  await expect(toast.getByRole('button', { name: 'View result' })).toHaveCount(0)
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/own.png` })
  await tile.getByRole('button', { name: 'Compare with the previous run' }).click()
  await expect(page).toHaveURL(/\/qa\/compare\/new$/)
})

test('print: a result prints all findings without the controls of the table', async ({ page }) => {
  await pinEnglish(page)
  const findings = Array.from({ length: 14 }, (_, i) => ({
    id: i + 1,
    severity: i < 12 ? 'high' : 'low',
    name: `Finding ${String(i + 1).padStart(2, '0')}`,
    url: '/',
    tool: 'axe',
    reference: '',
    hidden: false,
  }))
  await page.route('**/api/findings?*', (route) => route.fulfill({ json: findings }))
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  const rows = page.locator('td.sqa-cell-main').filter({ hasText: /^Finding \d\d$/ })
  await expect(rows).toHaveCount(5)
  await page.evaluate(() => {
    // After the listeners of the app: what is on the page now is what gets printed.
    window.addEventListener('beforeprint', () => {
      window.printed = document.querySelectorAll('td.sqa-cell-main').length
    })
  })
  await page.pdf()
  expect(await page.evaluate(() => window.printed)).toBe(12)
  await expect(rows).toHaveCount(5)
  await page.emulateMedia({ media: 'print' })
  await expect(page.getByText('Not listed: 2 of low severity')).toBeVisible()
  await expect(page.getByText('Show low and info (2)')).toBeHidden()
  for (const part of ['.sqa-row-check', '.sqa-row-actions', '.sqa-table-foot select', '.sqa-table-search'])
    await expect(page.locator(part).first()).toBeHidden()
  await page.emulateMedia({ media: 'screen' })
  await page.locator('.sqa-table-search input').first().fill('Finding 1')
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.sqa-table-search').first()).toBeVisible() // says why rows are missing
})

test('print: no empty table when only low findings are there', async ({ page }) => {
  await pinEnglish(page)
  const low = { id: 1, severity: 'low', name: 'Finding 01', url: '/', tool: 'axe', reference: '', hidden: false }
  await page.route('**/api/findings?*', (route) => route.fulfill({ json: [low] }))
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  await expect(page.getByText('Show low and info (1)')).toBeVisible()
  const heading = page.locator('thead').filter({ has: page.getByLabel('Select all on this page') })
  await expect(heading).toBeVisible()
  await page.emulateMedia({ media: 'print' })
  await expect(page.getByText('Not listed: 1 of low severity')).toBeVisible()
  await expect(heading).toBeHidden()
})

test('print: while the page still loads its charts', async ({ page }) => {
  await pinEnglish(page)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript(() => {
    const until = performance.now() + 2500
    const print = () => {
      window.dispatchEvent(new Event('beforeprint'))
      window.dispatchEvent(new Event('afterprint'))
      if (performance.now() < until) requestAnimationFrame(print)
      else window.done = true
    }
    requestAnimationFrame(print)
  })
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  await page.waitForFunction(() => window.done)
  await expect(page.locator('td.sqa-cell-main').first()).toBeVisible()
  expect(await page.locator('canvas').count()).toBeGreaterThan(0)
  expect(errors).toEqual([])
})

test('print: a chart that is still being built does not take the page down', async ({ page }) => {
  await pinEnglish(page)
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.addInitScript(() => {
    window.localStorage.setItem('sqa.theme', 'dark')
    new MutationObserver((_, watch) => {
      if (!document.querySelector('canvas')) return
      watch.disconnect()
      // In every frame of the build: only some of them hit the exchange of the canvas.
      let frames = 0
      const print = () => {
        window.dispatchEvent(new Event('beforeprint'))
        window.dispatchEvent(new Event('afterprint'))
        if (++frames < 12) requestAnimationFrame(print)
        else window.printed = true
      }
      requestAnimationFrame(print)
    }).observe(document, { childList: true, subtree: true })
  })
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  await expect.poll(() => page.evaluate(() => window.printed), { timeout: 15000 }).toBe(true)
  await expect(page.getByText(/Run detail/)).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-bs-theme', 'dark')
  expect(errors, errors.join('\n')).toEqual([])
})

test('action menu: stays at its button when content above it loads later', async ({ page }) => {
  await pinEnglish(page)
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'networkidle' }) // charts above the table push the button out of the window
  const button = page.locator('.sqa-row-actions button').first()
  await button.click()
  const menu = page.locator('.sqa-action-menu')
  await expect(menu).toBeVisible()
  const gap = () =>
    page.evaluate(() => {
      const [b, m] = ['.sqa-row-actions button', '.sqa-action-menu'].map((s) => document.querySelector(s).getBoundingClientRect())
      return Math.round(Math.min(Math.abs(m.top - b.bottom), Math.abs(b.top - m.bottom)))
    })
  expect(await gap()).toBe(4)
  await page.evaluate(() => {
    const late = document.createElement('div')
    late.style.height = '60px'
    document.querySelector('.sqa-content').prepend(late)
  })
  await expect.poll(gap).toBe(4)
  // The button itself is pushed out of the window: the menu can still be used.
  await page.evaluate(() => {
    const late = document.createElement('div')
    late.style.height = '3000px'
    document.querySelector('.sqa-content').prepend(late)
  })
  await expect(menu.getByRole('button').first()).toBeInViewport({ ratio: 1 })
})

test('page list without a page on the chosen domain: only the start page is checked, the dialog says so and opens the list', async ({ page }) => {
  await pinEnglish(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      json: { ...(await response.json()), managed: false, auth: 'local', control: false, runner: true, edition: 'os', plugins: [], features: [] },
    })
  })
  const proven = (domain) => ({ domain, verified_at: 1766000000, checked_at: 1766000000 })
  await page.route('**/api/target/list', (route) =>
    route.fulfill({ json: { file: 'x.txt', targets: [proven('shop.example.com'), proven('app.example.com')] } }),
  )
  const pages = [{ url: 'https://app.example.com/course/view.php?id=2', domain: 'app.example.com' }]
  await page.route('**/api/pages', (route) =>
    route.fulfill({ json: { domains: ['app.example.com', 'shop.example.com'], pages, off: [], found: [], titles: {}, exclude: {} } }),
  )
  await websites(page, 'app.example.com', 'shop.example.com')
  await page.goto(BASE + 'qa')
  const dialog = page.getByRole('dialog')
  const startOn = async (site) => {
    await page.locator('.sqa-site-button').click()
    await page.getByRole('option', { name: site }).click()
    await page.getByRole('button', { name: 'Set up test' }).click()
    await dialog.getByRole('radio', { name: /^Page list/ }).check()
  }
  const go = dialog.locator('button[type=submit]')
  const why = dialog.getByText('Only the start page is switched on for shop.example.com')
  await startOn('app.example.com')
  await expect(why).toHaveCount(0)
  await expect(go).toBeEnabled()
  await page.keyboard.press('Escape')
  await startOn('shop.example.com')
  await expect(why).toBeVisible()
  await expect(go).toBeEnabled()
  await dialog.getByRole('button', { name: 'View and change the list of pages' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/\/domains#shop\.example\.com$/)
  await expect(page.getByRole('textbox', { name: 'Add pages' })).toBeVisible()
})

test('a website that lost its proof is grey everywhere, says why and keeps its results', async ({ page }) => {
  await ownRunner(page)
  await pinEnglish(page)
  const [lost, proven] = ['app.example.com', 'shop.example.com']
  const targets = [
    { domain: lost, verified_at: null, checked_at: 1766000000, token: 'abc' },
    { domain: proven, verified_at: 1766000000, checked_at: 1766000100, silent: true, token: 'def' },
  ]
  await page.route('**/api/target/list', (route) => route.fulfill({ json: { file: 'tb-uuid.txt', limit: null, targets } }))
  await page.route('**/api/sites?*', (route) =>
    route.fulfill({
      json: [
        { site: lost, runs: 3, hidden: 0, last: '2026-12-30T10:00:00Z' },
        { site: proven, runs: 1, hidden: 0, last: '2026-12-29T10:00:00Z' },
      ],
    }),
  )
  await page.route('**/api/pages', (route) =>
    route.fulfill({ json: { pages: [], off: [], found: [], titles: {}, domains: [lost, proven], exclude: {}, finds: false } }),
  )
  await page.goto(BASE + 'qa', { waitUntil: 'load' })
  const note = page.locator('.sqa-nodomain')
  const menu = page.locator('.sqa-site-button')
  const start = page.locator('.sqa-area-head').getByRole('button', { name: 'Set up test' })
  // The website in view has lost its proof: marked, with the reason, and no test starts for another one by mistake.
  await expect(menu).toContainText('Not verified')
  await expect(note).toContainText('app.example.com is not verified')
  await expect(start).toHaveAttribute('aria-disabled', 'true')
  await start.press('Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.sqa-runs-table, .sqa-table').first()).toBeVisible()
  // The other one starts as usual.
  await menu.click()
  await expect(page.getByRole('option', { name: /app\.example\.com.*Not verified/ })).toBeVisible()
  await page.getByRole('option', { name: /shop\.example\.com/ }).click()
  await expect(note).toHaveCount(0)
  await start.click()
  // Its dialog names the outage before the start and offers no other website.
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Target: shop.example.com')
  await expect(dialog).toContainText('shop.example.com does not answer properly at the moment')
  await expect(dialog).not.toContainText(lost)
  // The domains page shows the way to the proof, and a silent website keeps its own.
  await page.goto(BASE + 'domains', { waitUntil: 'load' })
  const unproven = page.getByRole('region', { name: lost })
  await expect(unproven).toContainText('Not verified')
  await expect(unproven).toContainText('Earlier results stay readable')
  await expect(unproven.getByRole('button', { name: /^Pages/ })).toHaveCount(0)
  await expect(page.getByRole('region', { name: proven })).toContainText('does not answer at the moment')
})

test('findings: a reference explains itself and leads to the rule; SEO shows low findings until somebody hides them', async ({ page }) => {
  await pinEnglish(page)
  const row = (id, tool, severity, name, reference) => ({ id, tool, severity, name, reference, url: '/', hidden: false })
  const byRun = (url) =>
    url.includes('run-aaa')
      ? [
          row(1, 'axe', 'high', 'Links must have discernible text', 'wcag2a, wcag244, wcag412'),
          row(2, 'axe', 'high', 'Something new', 'cat.color, best-practice'),
        ]
      : [row(3, 'lighthouse', 'info', 'Unused CSS', 'audit:unused-css-rules')]
  await page.route('**/api/findings?*', (r) => r.fulfill({ json: byRun(r.request().url()) }))
  await page.goto(BASE + 'accessibility/runs/run-aaa', { waitUntil: 'load' })
  await page.getByRole('button', { name: 'WCAG 2.4.4, 4.1.2' }).click()
  const link = page.getByRole('link', { name: 'Rule 2.4.4 of the WCAG at the W3C' })
  await expect(link).toBeVisible()
  await expect(link).toHaveAttribute('href', 'https://www.w3.org/WAI/WCAG22/Understanding/link-purpose-in-context.html')
  await page.keyboard.press('Escape')
  await expect(link).toBeHidden()
  await expect(page.getByRole('cell', { name: 'cat.color, best-practice' })).toBeVisible()

  const low = page.getByRole('checkbox', { name: 'Show low and info (1)' })
  await page.goto(BASE + 'seo/runs/run-seo3', { waitUntil: 'load' })
  await expect(low).toBeChecked()
  await expect(page.getByRole('cell', { name: 'Unused CSS', exact: true })).toBeVisible()
  await low.uncheck()
  await page.reload({ waitUntil: 'load' })
  await expect(low).not.toBeChecked()
})
