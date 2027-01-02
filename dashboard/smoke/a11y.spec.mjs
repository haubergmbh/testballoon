// The dashboard itself has to pass what it checks on other websites: axe on every page and in the dialogs, and the way through it
// with the keyboard alone. The contrast is measured in all
// four appearances.
import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

// One test opens several pages and runs axe on each, which takes a while on a busy machine.
test.describe.configure({ timeout: 90000 })

const PAGES = {
  overview: ['/', '/account', '/settings', '/runner', '/domains', '/domains#app.example.com', '/status', '/deleted-runs'],
  QA: ['/qa', '/qa/tests', '/qa/compare', '/qa/compare/new', '/qa/reports', '/qa/settings'],
  'load test and security': ['/loadtest', '/loadtest/tests', '/loadtest/settings', '/security', '/security/settings'],
  results: ['/accessibility', '/accessibility/runs/run-aaa', '/seo', '/seo/settings', '/monitoring', '/monitoring/moodle'],
}

// The dashboard with its own runner and one local account, like the open source edition.
async function open(page, path) {
  await page.addInitScript(() => window.localStorage.setItem('sqa.lang', 'en'))
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    const own = { managed: false, auth: 'local', control: false, target_domain: '', edition: 'os', features: [], account_email: 'admin@example.com' }
    await route.fulfill({ response, json: { ...(await response.json()), ...own } })
  })
  await page.goto(path, { waitUntil: 'networkidle' })
  await expect(page.locator('h1')).toHaveCount(1)
}

// The other appearances. The dashboard follows the system; without motion no colour is measured half way.
const VIEWS = [
  { colorScheme: 'dark', contrast: 'no-preference' },
  { colorScheme: 'dark', contrast: 'more' },
  { colorScheme: 'light', contrast: 'more' },
]

// Everything in the light view, then the contrast once more in the others.
async function check(page, where) {
  await page.emulateMedia({ colorScheme: 'light', contrast: 'no-preference', reducedMotion: 'reduce' })
  const { violations } = await new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } }).analyze()
  const found = violations.flatMap((v) => v.nodes.map((n) => `${where}: ${v.id}: ${n.html.slice(0, 160)}`))
  for (const view of VIEWS) {
    const high = view.contrast === 'more'
    await page.emulateMedia(view)
    await expect(page.locator(`html[data-bs-theme=${view.colorScheme}]${high ? '[data-contrast=high]' : ':not([data-contrast])'}`)).toHaveCount(1)
    const result = await new AxeBuilder({ page }).withRules('color-contrast').analyze()
    found.push(
      ...result.violations.flatMap((v) => v.nodes.map((n) => `${where}, ${view.colorScheme}${high ? ', high contrast' : ''}: ${n.html.slice(0, 160)}`)),
    )
  }
  await page.emulateMedia({ colorScheme: 'light', contrast: 'no-preference' })
  expect(found, found.join('\n')).toEqual([])
}

test('axe finds nothing in the quick start and the note about a missing domain', async ({ page }) => {
  for (const path of ['qa-runs*', 'sites?*']) await page.route('**/api/' + path, (route) => route.fulfill({ json: [] }))
  await page.route('**/api/run/list*', (route) => route.fulfill({ json: { runs: [], jobs: [] } }))
  await page.route('**/api/target/list', (route) => route.fulfill({ json: { file: 'tb-uuid.txt', targets: [] } }))
  await page.route('**/api/monitor?*', (route) => route.fulfill({ json: { checks: [], domains: [], now: 1766000000, intervals: [5], max: 3 } }))
  await page.setViewportSize({ width: 390, height: 844 })
  for (const path of ['/', '/qa', '/monitoring']) {
    await open(page, path)
    await expect(page.locator(path === '/' ? '.sqa-quick .btn' : '.sqa-nodomain .btn').first()).toBeVisible()
    await check(page, path)
  }
})

test('axe finds nothing where a website has no proof', async ({ page }) => {
  const targets = [
    { domain: 'app.example.com', verified_at: null, checked_at: 1766000000 },
    { domain: 'shop.example.com', verified_at: 1766000000, checked_at: 1766000100, silent: true },
  ]
  await page.route('**/api/target/list', (route) => route.fulfill({ json: { file: 'tb-uuid.txt', targets } }))
  await page.route('**/api/sites?*', (route) =>
    route.fulfill({ json: targets.map((d, i) => ({ site: d.domain, runs: 2 - i, hidden: 0, last: `2026-12-${30 - i}T10:00:00Z` })) }),
  )
  await open(page, '/qa')
  await expect(page.locator('.sqa-nodomain')).toBeVisible()
  await page.locator('.sqa-site-button').click()
  await expect(page.locator('.sqa-site-item.sqa-unproven')).toBeVisible()
  await check(page, '/qa')
  await open(page, '/domains')
  await check(page, '/domains')
})

for (const [size, viewport] of Object.entries({ computer: { width: 1280, height: 900 }, phone: { width: 390, height: 844 } })) {
  for (const [name, paths] of Object.entries(PAGES)) {
    test(`axe finds nothing on a ${size}: ${name}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      for (const path of paths) {
        await open(page, path)
        await expect(page).toHaveURL(path)
        await check(page, path)
      }
    })
  }
}

test('every page has its own title and one main heading', async ({ page }) => {
  await open(page, '/qa/tests')
  await expect(page).toHaveTitle('QA · Tests · TestBalloon')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('QA · Tests')
  await page.locator('.sqa-sidenav').getByRole('button', { name: 'Overview' }).click()
  await expect(page).toHaveTitle('Overview · TestBalloon')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Overview')
})

test('keyboard: skip the navigation, a new page starts at its heading', async ({ page }) => {
  await open(page, '/')
  await page.keyboard.press('Tab')
  const skip = page.getByRole('link', { name: 'Skip to content' })
  await expect(skip).toBeFocused()
  await expect(skip).toBeInViewport()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('main')).toBeFocused()
  await expect(page).toHaveURL('/')

  const heading = page.getByRole('heading', { level: 1 })
  await page.locator('.sqa-sidenav').getByRole('button', { name: 'Accessibility', exact: true }).press('Enter')
  await expect(heading).toBeFocused()
  // The link into the run is gone with the list, so reading goes on at the top.
  await page.getByRole('button', { name: 'Open result' }).press('Enter')
  await expect(page).toHaveURL('/accessibility/runs/run-aaa')
  await expect(heading).toBeFocused()
})

test('keyboard: a dialog keeps the focus and gives it back', async ({ page }) => {
  await open(page, '/qa')
  const start = page.getByRole('button', { name: 'Set up test' })
  await start.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await check(page, 'start dialog')
  const inside = () => dialog.evaluate((el) => el.contains(document.activeElement))
  expect(await inside()).toBe(true)
  for (const key of ['Shift+Tab', 'Tab', ...Array(12).fill('Tab')]) {
    await page.keyboard.press(key)
    expect(await inside(), key).toBe(true)
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(start).toBeFocused()
})

test('keyboard: the editor of a screenshot is a dialog, notes are formatted without a mouse', async ({ page }) => {
  await open(page, '/accessibility/runs/run-aaa')
  const edit = page.getByRole('button', { name: 'Add a note or markup' }).first()
  await edit.press('Enter')
  const dialog = page.getByRole('dialog')
  await check(page, 'screenshot editor')
  const note = dialog.getByRole('textbox', { name: 'Note' })
  await note.fill('important')
  await note.press('ControlOrMeta+a')
  await dialog.getByRole('button', { name: 'Bold' }).press('Enter')
  await expect(note.locator('b')).toHaveText('important')
  page.once('dialog', (d) => d.accept())
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(edit).toBeFocused()
})
