import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, request } from 'playwright'

// Logins for a standard suite. They happen here, before the suite starts, and leave one saved
// session per identity: the suite and its report never see a password or a one-time token.
export const RECIPES = {
  moodle: { loginUrl: '/login/index.php', marker: '/login/', username: '#username', password: '#password', submit: '#loginbtn' },
  wordpress: { loginUrl: '/wp-login.php', marker: 'wp-login', username: '#user_login', password: '#user_pass', submit: '#wp-submit' },
}

export const ROLES = ['guest', 'student', 'trainer'] // never an admin

export const rolesProblem = (roles) =>
  Array.isArray(roles) && roles.length && new Set(roles).size === roles.length && roles.every((r) => ROLES.includes(r)) ? '' : 'unknown role'

// How an identity signs in, or null when it cannot.
export function strategyOf(identity, app) {
  if (!identity || typeof identity !== 'object') return null
  if (identity.otl_token && identity.otl_endpoint) {
    return { kind: 'otl', token: String(identity.otl_token), endpoint: String(identity.otl_endpoint) }
  }
  const recipe = RECIPES[identity.target_app || app]
  if (!recipe || !identity.username || !identity.password) return null
  return { kind: 'form', recipe, username: String(identity.username), password: String(identity.password), rights: String(identity.rights_endpoint || '') }
}

// [{label, strategy}] with unique labels; identities that cannot sign in are left out.
export function usableIdentities(list, app) {
  const seen = new Set()
  const out = []
  for (const id of Array.isArray(list) ? list.slice(0, 10) : []) {
    const label = String((id && id.label) || '')
      .trim()
      .slice(0, 64)
    const strategy = strategyOf(id, app)
    if (!label || seen.has(label) || !strategy) continue
    seen.add(label)
    out.push({ label, strategy })
  }
  return out
}

// The sessions of the test roles, in their order; a guest has none. Throws when a role cannot sign in: its pages would be tested as a guest.
export function roleSessions(roles, sessions) {
  return roles.map((label) => {
    const found = label === 'guest' ? { label } : sessions.find((s) => s.label === label)
    if (!found) throw new Error(`no login for the role ${label}`)
    return found
  })
}

const leftLogin = (marker) => (url) => !new URL(url).pathname.includes(marker)

export async function signIn(page, strategy, origin) {
  if (strategy.kind === 'otl') {
    if (new URL(strategy.endpoint).origin !== origin) throw new Error('one-time login of another site')
    const resp = await page.context().request.post(strategy.endpoint, { form: { token: strategy.token }, maxRedirects: 5 })
    if (!resp.ok()) throw new Error(`one-time login failed (${resp.status()})`)
    await page.goto('/my/')
    await page.waitForURL(leftLogin('/login/'), { timeout: 15_000 })
    return
  }
  const r = strategy.recipe
  await page.goto(r.loginUrl)
  // Never type a password into a page the site redirected us to.
  if (new URL(page.url()).origin !== origin) throw new Error('the login page is on another site')
  // Moodle keeps its login token in the session, which requests still running at that moment can overwrite.
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {})
  await page.fill(r.username, strategy.username)
  await page.fill(r.password, strategy.password)
  await page.click(r.submit)
  await page.waitForURL(leftLogin(r.marker), { timeout: 15_000 })
}

// The crawl must not start; the message says why.
export class CrawlRefused extends Error {}

// Asks the paired website whether the signed-in account is an administrator. Only a clear no counts.
export async function refuseAdmin(context, endpoint, origin) {
  if (!endpoint || new URL(endpoint).origin !== origin) throw new CrawlRefused('the website is not paired, so the rights of the account are unknown')
  const url = new URL(endpoint)
  url.searchParams.set('t', String(Date.now())) // no answer from a cache
  let answer = null
  try {
    const resp = await context.request.get(url.toString(), { maxRedirects: 0, timeout: 15_000 })
    if (resp.status() === 200) answer = await resp.json()
  } catch {
    /* no clear answer */
  }
  if (answer?.v !== 1 || answer.signed_in !== true || typeof answer.admin !== 'boolean') {
    throw new CrawlRefused('the TestBalloon plugin of the website did not confirm the rights of the account')
  }
  if (answer.admin) throw new CrawlRefused('the account has administrator rights')
}

// Signs every identity in and saves its session. Returns [{label, state}]; throws when a login fails. noAdmin: refuse
// administrators among the stored accounts; the website itself guarantees that for one-time logins.
export async function saveSessions(identities, target, workdir, { noAdmin = false, step = () => {} } = {}) {
  if (!identities.length) return []
  const { origin } = new URL(target)
  const browser = await chromium.launch()
  try {
    const out = []
    for (const [i, { label, strategy }] of identities.entries()) {
      step('login', { role: label })
      const context = await browser.newContext({ baseURL: target })
      await signIn(await context.newPage(), strategy, origin)
      if (noAdmin && strategy.kind === 'form') await refuseAdmin(context, strategy.rights, origin)
      const state = join(workdir, `session-${i}.json`)
      await context.storageState({ path: state })
      await context.close()
      out.push({ label, state })
    }
    return out
  } finally {
    await browser.close()
  }
}

// Where a session ends. Both systems ask first, and the answer to that question carries the key for it.
const LOGOUTS = [
  { cookie: /^MoodleSession/, path: '/login/logout.php', key: /name="sesskey"[^>]*value="(\w+)"/, param: 'sesskey' },
  { cookie: /^wordpress_logged_in/, path: '/wp-login.php?action=logout', key: /_wpnonce=(\w+)/, param: '_wpnonce' },
]

// Ends the sessions that saveSessions left in workdir, otherwise they stay open on the website for hours. Never fails a run.
export async function signOut(target, workdir, log = () => {}) {
  const files = readdirSync(workdir).filter((f) => /^session-\d+\.json$/.test(f))
  await Promise.all(
    files.map(async (file) => {
      let http
      try {
        http = await request.newContext({ baseURL: target, storageState: join(workdir, file), timeout: 8_000 })
        const { cookies } = await http.storageState()
        const site = LOGOUTS.find((l) => cookies.some((c) => l.cookie.test(c.name)))
        if (!site) return
        const key = site.key.exec(await (await http.get(site.path, { maxRedirects: 0 })).text())?.[1]
        if (!key) return // already signed out
        const url = new URL(site.path, target)
        url.searchParams.set(site.param, key)
        await http.get(url.href, { maxRedirects: 0 })
      } catch {
        log('a test account could not be signed out')
      } finally {
        await http?.dispose()
      }
    }),
  )
}

// The passwords of a job, to be masked in every text that leaves the run.
export function secretsOf(identity) {
  return [identity, ...(identity?.identities || [])]
    .map((i) => i?.password)
    .filter(Boolean)
    .map(String)
}

export function maskSecret(text, secret) {
  return secret ? String(text).split(secret).join('***') : String(text)
}
