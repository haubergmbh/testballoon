// Finds the pages an account can reach by following links while signed in. It must not change anything: only
// links are opened, nothing is clicked or sent, and links that look like an action are left out.
import { chromium } from 'playwright'
import { normUrl } from './capture.mjs'
import { excluder } from './page-rules.mjs'
import { stateOf } from './page-state.mjs'
import { gotoPatiently, newPatience } from './patience.mjs'

export const PAUSE_MS = 300
// Links that end the session or change something. Rather one page too few than one action too many.
const ACTION =
  /log-?out|sign-?out|log-?off|abmeld|delet|remov|trash|l(?:oe|ö)sch|unenrol|enrolself|subscri|uninstall|deactivat|purge|(?<![a-z])reset|switchrole|markposts|add[-_]to[-_]|startattempt|\/attempt\.php|\/launch\.php|\/player\.php|\/wp-admin\/|\/admin\//i
// Pages to sign in, register or ask for a new password.
const SIGN_IN =
  /\/(?:(?:wp-)?log-?in|sign-?in|sign-?up|register|registrieren|anmelden|einloggen|(?:forgot|lost|reset)[-_]?password|password[-_]?reset|passwort[-_]?vergessen)(?:\.\w+)?(?:\/|$)/i
const SECRET_KEY = /^(?:sesskey|token|key|hash|signature)$|nonce$/i
// Also inside another value, such as the address to return to.
const SECRET_INSIDE = /(?:sesskey|nonce)=/i
const COMMAND_KEY = /^(?:action|do|cmd|task|mark|confirm|cancel|approve)$/i
const HARMLESS_COMMAND = /^(?:view|list|show|grading|grader)$/i
// The same page in another language, order or month, and files.
const VARIANT_KEY = /^(?:lang|time|tsort|tdir|tifirst|tilast|thide|tshow|treset|expand|collapse|replytocom|edit|notifyeditingon|download|forcedownload)$/i
const FILE = /\/(?:plugin|draft|token)file\.php|\.(?:pdf|zip|gz|mbz|docx?|xlsx?|pptx?|odt|csv|ics|mp[34]|webm|mov|jpe?g|png|gif|svg|webp|xml|json|txt)$/i

// Pages of Moodle about people: participants, profiles (with the login code of the app), grades, logs, messages, submissions, attempts.
const PERSONAL =
  /\/(?:user|grade|report|message|notes|cohort|group)\/|\/enrol\/(?:users|instances)\.php|\/badges\/(?:recipients|award)\.php|\/course\/recent\.php|\/mod\/[a-z0-9_]+\/(?:report|review|grade|grading|show_entries|submissions?|responses?|participants?|userreport|user)\b[^/]*\.php|\/completion\//i

// Some links are masked once too often (`&amp;amp;sesskey=` in the page), so the browser asks for a parameter `amp;sesskey`.
// The checks read the address as it was meant.
function parsed(url) {
  const u = new URL(url)
  u.search = u.search.replace(/(?:&|%26)(?:amp(?:;|%3b))+/gi, '&')
  return u
}

// A run that takes pictures leaves these pages out: names, addresses and grades of real people do not belong on them.
export function isPersonal(url) {
  const u = parsed(url)
  return (
    PERSONAL.test(decoded(u.pathname)) ||
    /^grad(?:ing|er)$/i.test(u.searchParams.get('action') || '') ||
    (/\/mod\//.test(u.pathname) && u.searchParams.has('userid'))
  )
}

function decoded(text) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

export function isAction(url) {
  const u = parsed(url)
  return (
    ACTION.test(decoded(u.pathname + u.search)) ||
    SECRET_INSIDE.test(decoded(u.search)) ||
    [...u.searchParams].some(([k, v]) => SECRET_KEY.test(k) || (COMMAND_KEY.test(k) && !HARMLESS_COMMAND.test(v)))
  )
}

export const isSignIn = (url) => SIGN_IN.test(decoded(new URL(url).pathname))

export function isVariantOrFile(url) {
  const u = parsed(url)
  return FILE.test(u.pathname) || [...u.searchParams.keys()].some((k) => VARIANT_KEY.test(k))
}

// Moodle loads parts of a page, such as the own courses, its texts or the files of a form, with POST requests that only read.
function readsMoodle(request) {
  const { pathname, searchParams } = new URL(request.url())
  if (pathname.endsWith('/repository/draftfiles_ajax.php'))
    return searchParams.getAll('action').join() === 'list' && !/(?:^|&)action=/.test(request.postData() || '')
  if (!/\/lib\/ajax\/service(?:-nologin)?\.php$/.test(pathname)) return false
  try {
    const calls = JSON.parse(request.postData())
    return Array.isArray(calls) && calls.length > 0 && calls.every((c) => /^[a-z0-9]+(?:_[a-z0-9]+)*_get_[a-z0-9_]+$/.test(c.methodname))
  } catch {
    return false
  }
}

// Requests that only read. Following links needs no pictures, a screenshot does.
export function readsOnly(request) {
  if (!['GET', 'HEAD'].includes(request.method())) return readsMoodle(request)
  return request.resourceType() !== 'document' || !isAction(request.url())
}

export function mayRequest(request) {
  return !['image', 'media', 'font'].includes(request.resourceType()) && readsOnly(request)
}

// Handler for page.route(). A tour of Moodle would cover the page and count as seen: it gets the answer that there is none.
export function onlyIf(allowed) {
  return (route) => {
    const request = route.request()
    if (allowed(request)) return route.continue()
    if (new URL(request.url()).searchParams.get('info') === 'tool_usertours_fetch_and_start_tour') return route.fulfill({ json: [{ error: false, data: {} }] })
    return route.abort()
  }
}

const MISSING = [404, 410]

// sessions: [{label, state?}]. seeds: the first pages. area: links are only followed on the seeds, the pages of a released area.
// noPeople: leave out the pages about people. Every role also opens what another one found. depth: how many links away from the seeds, 0 = any. exclude: patterns of page-rules.mjs.
// Returns {pages: [{url, title, parent, states, status}], truncated, skipped, excluded, personal}.
export async function explore({
  target,
  sessions,
  seeds,
  area,
  maxPages,
  depth = 0,
  exclude = [],
  deadline,
  stop = null,
  log,
  step = () => {},
  pauseMs = PAUSE_MS,
  noPeople = false,
  patience = newPatience(),
}) {
  const { origin } = new URL(target)
  const first = [...new Set(seeds.map((u) => normUrl(u, target)))].filter((u) => new URL(u).origin === origin && !isAction(u))
  const inArea = new Set(first)
  const found = new Map() // url -> page
  const skipped = new Set()
  const personal = new Set()
  const excluded = new Set()
  const isExcluded = excluder(exclude)
  let truncated = false
  const add = (url, parent, level) => {
    if (found.has(url)) return
    if (found.size >= maxPages) truncated = true
    else found.set(url, { url, title: '', parent, level, states: {}, status: 0 })
  }
  for (const url of first) add(url, '', 0)

  const collect = async (page, { url: from, level }) => {
    if (depth && level >= depth) return
    for (const href of await page.$$eval('a[href]', (as) => as.map((a) => a.href))) {
      let next
      try {
        next = normUrl(href)
      } catch {
        continue
      }
      if (new URL(next).origin !== origin || isVariantOrFile(next) || isSignIn(next)) continue
      if (isAction(next)) skipped.add(next)
      else if (isExcluded(next)) excluded.add(next)
      else if (noPeople && isPersonal(next)) personal.add(next)
      else add(next, from, level + 1)
    }
  }
  const open = async (page, entry, label) => {
    let state = 'error'
    try {
      const resp = await gotoPatiently(page, entry.url, { home: target, patience, deadline, stop, log })
      if (new URL(page.url()).origin !== origin) {
        entry.states[label] = 'closed' // sent to another site: nothing of ours to see
        return
      }
      if (noPeople && isPersonal(page.url())) {
        // sent on to such a page
        personal.add(entry.url)
        found.delete(entry.url)
        return
      }
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {})
      state = MISSING.includes(resp?.status()) ? 'error' : stateOf(entry.url, resp?.status(), page.url())
      if (state === 'error') entry.status = Math.max(entry.status, resp?.status() || 0) // a server error weighs more
      if (state === 'open') {
        entry.title ||= (await page.title()).slice(0, 200)
        if (!area || inArea.has(entry.url)) await collect(page, entry)
      }
    } catch (e) {
      log(`could not open ${entry.url}: ${String(e.message).split('\n')[0]}`)
    }
    entry.states[label] = state
  }

  const browser = await chromium.launch()
  try {
    const visitors = []
    for (const { label, state } of sessions) {
      const context = await browser.newContext({ ...(state ? { storageState: state } : {}), serviceWorkers: 'block', acceptDownloads: false })
      await context.route('**/*', onlyIf(mayRequest))
      visitors.push({ label, page: await context.newPage() })
    }
    // The map grows while it is walked, so every role sees every page, whoever found it.
    let i = 0
    walk: for (const entry of found.values()) {
      i++
      for (const { label, page } of visitors) {
        if (Date.now() >= deadline || stop?.stopped) {
          truncated = true
          if (!stop?.stopped) step('late')
          break walk
        }
        step('page', { page: entry.url, role: label, i, of: found.size })
        await open(page, entry, label)
        if (entry.states[label] !== 'open') step(entry.states[label], { page: entry.url, role: label })
        await new Promise((resolve) => {
          setTimeout(resolve, pauseMs)
        })
      }
    }
    // A session that ended on the way would make every later page look closed.
    for (const { label, page } of visitors) {
      const sure =
        label !== 'guest' &&
        [...found.values()].find((p) => p.states[label] === 'open' && !visitors.some((v) => v.label === 'guest' && p.states.guest === 'open'))
      if (!sure || Date.now() >= deadline || stop?.stopped) continue
      const again = { ...sure, states: {} }
      await open(page, again, label)
      if (again.states[label] === 'closed') throw new Error('the session ended during the crawl')
    }
  } finally {
    await browser.close()
  }
  const pages = [...found.values()].filter((p) => Object.keys(p.states).length)
  // Moodle also answers 404 to a role that may not open a page. Where another role sees it, it exists.
  for (const p of pages.filter((x) => Object.values(x.states).includes('open') && MISSING.includes(x.status))) {
    for (const label of Object.keys(p.states)) if (p.states[label] === 'error') p.states[label] = 'closed'
  }
  return { pages, truncated, skipped: skipped.size, excluded: excluded.size, personal: personal.size }
}
