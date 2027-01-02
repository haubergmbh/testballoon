// What a run checked, one entry per check: stored by the ingest as {name, url, role, device, state, ms, found, rules,
// note, steps}. Pure: turns them into the rows CheckList draws and into the sentence that says what was tested.
import { PARTS, byNeed, pageStates } from './seoresult.js'
import { groupFindings } from './findingsresult.js'
import { A11Y_FINDINGS, SECURITY_FINDINGS } from './knownfindings.js'

// How a state looks (Light) and which filter it belongs to, in the order of the filters.
export const CHECK_STATES = { failed: 'down', flaky: 'warn', warn: 'warn', closed: 'info', skipped: 'unknown', ok: 'ok' }
const FROM_LIGHT = { down: 'failed', warn: 'warn', ok: 'ok', unknown: 'skipped' }
const DEVICES = ['desktop', 'tablet', 'mobile']
const ROLES = ['guest', 'student', 'trainer']

// Titles of our own suites. A saved test keeps the names the user gave it.
const OWN_TITLES = {
  'target responds over HTTP': 'home',
  'moodle login page is reachable': 'login',
  'wordpress login page is reachable': 'login',
  'student can log in and reach the dashboard': 'signin',
  'user can log in and reach the dashboard': 'signin',
  'student dashboard renders': 'start',
  'user dashboard renders': 'start',
}
const OWN_NAMES = [
  'cert',
  'redirect',
  'hsts',
  'csp',
  'nosniff',
  'frame',
  'referrer',
  'permissions',
  'cookies',
  'page',
  'zap',
  'zapActive',
  'nuclei',
  'nucleiActive',
]

const shortUrl = (url) =>
  String(url || '')
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '')
const stateOf = (state) => (Object.hasOwn(CHECK_STATES, state) ? state : 'skipped')

function titleOf(check, suite, t) {
  const name = String(check.name || '')
  if (suite !== 'custom') {
    if (Object.hasOwn(OWN_TITLES, name)) return t('chk.own.' + OWN_TITLES[name])
    if (OWN_NAMES.includes(name)) return t('chk.rule.' + name)
  }
  return name || shortUrl(check.url)
}

// The words next to the light: what came out, not only whether it passed.
function resultOf(check, suite, t) {
  if (check.error) return t('chk.unmeasured')
  if (check.scores)
    return PARTS.filter((k) => check.scores[k] != null)
      .map((k) => `${t('seo.part.' + k)} ${check.scores[k]}`)
      .join(' · ')
  const found = check.found == null ? '' : t(check.found === 0 ? 'chk.found0' : check.found === 1 ? 'chk.found1' : 'chk.found', { n: check.found })
  return [found, check.rules > 0 && t('chk.rules', { n: check.rules })].filter(Boolean).join(' · ')
}

// The pages of an SEO & speed run are stored with their scores, so they need no list of their own.
// The weakest page comes first.
function seoChecks(run, findings) {
  return pageStates(run, findings)
    .sort(byNeed)
    .map(({ url, scores, state, error }) => ({ url, scores, error, state: FROM_LIGHT[state] }))
}

const SEVERE = ['critical', 'high']
const TOOL_OF = { zap: 'zap', zapActive: 'zap', nuclei: 'nuclei', nucleiActive: 'nuclei' }

// The checks of a scan are judged by the findings that still count, so a hidden one no longer marks its check.
function withFindings(check, suite, findings) {
  if (!['ok', 'warn', 'failed'].includes(check.state) || check.note) return check
  const mine = findings.filter(
    (f) =>
      f &&
      !f.hidden &&
      (Array.isArray(check.finds) ? check.finds.includes(f.name) : suite === 'security' ? f.tool === TOOL_OF[check.name] : f.url === check.url),
  )
  const state = mine.some((f) => SEVERE.includes(f.severity))
    ? 'failed'
    : mine.some((f) => f.severity === 'medium' || (check.finds && f.severity === 'low'))
      ? 'warn'
      : 'ok'
  return { ...check, state, found: check.finds ? null : groupFindings(mine, suite === 'accessibility' ? A11Y_FINDINGS : SECURITY_FINDINGS).length } // causes, as listed below it
}

// null: this run brought no list, so nothing may be claimed about its checks.
export function checksOf(run, stored, findings) {
  if (run.suite === 'lighthouse') return Object.keys((run.kpis && run.kpis.scores) || {}).length ? seoChecks(run, findings) : null
  if (!Array.isArray(stored) || !stored.length) return null
  if (!['accessibility', 'basecheck', 'security'].includes(run.suite) || !Array.isArray(findings)) return stored
  const judged = stored.map((c) => withFindings(c, run.suite, findings))
  return run.suite === 'accessibility' ? judged.sort((a, b) => (b.found || 0) - (a.found || 0)) : judged // the list sorts by state on top of it
}

export function checkRows(run, checks, t) {
  const several = (key) => new Set(checks.map((c) => c[key] || '')).size > 1
  const [roles, devices, urls] = [several('role'), several('device'), several('url')]
  const scan = ['accessibility', 'basecheck', 'security', 'lighthouse'].includes(run.suite)
  return checks.map((c, i) => {
    const state = stateOf(c.state)
    const title = titleOf(c, run.suite, t)
    const address = shortUrl(c.url)
    return {
      key: i,
      url: c.url,
      state,
      light: CHECK_STATES[state],
      title,
      // Scans use the words of the light, like the verdict above them.
      label: t(scan && ['ok', 'warn', 'failed'].includes(state) ? 'light.' + CHECK_STATES[state] : 'chk.s.' + state),
      ms: c.ms,
      note: c.note || '',
      steps: Array.isArray(c.steps) ? c.steps : [],
      sub: [
        urls && address !== title && address,
        roles && c.role && (ROLES.includes(c.role) ? t('chk.role.' + c.role) : c.role),
        devices && c.device && (DEVICES.includes(c.device) ? t('chk.device.' + c.device) : c.device),
      ]
        .filter(Boolean)
        .join(' · '),
      result: resultOf(c, run.suite, t),
    }
  })
}

// The first folder of an address, below a language: /de/blog/a → /de/blog.
export function folderOf(url) {
  let parts
  try {
    parts = new URL(url).pathname.split('/').filter(Boolean)
  } catch {
    return '/'
  }
  const n = parts.length > 1 && /^[a-z]{2}(?:[-_][a-z]{2})?$/i.test(parts[0]) ? 2 : 1
  return parts.length > n ? '/' + parts.slice(0, n).join('/') : '/'
}

const MANY = 25
// The parts of the website in a long list: [{path, n, bad}], most to do first. Empty when choosing one would not help.
export function foldersOf(rows) {
  const pages = rows.filter((r) => r.url)
  if (pages.length <= MANY) return []
  const found = new Map()
  for (const r of pages) {
    const path = r.part || folderOf(r.url)
    const f = found.get(path) || { path, n: 0, bad: 0 }
    f.n++
    if (['failed', 'warn', 'flaky'].includes(r.state)) f.bad++
    found.set(path, f)
  }
  return found.size > 1 ? [...found.values()].sort((a, b) => b.bad - a.bad || b.n - a.n) : []
}

// [[state, label, number]] of the states that occur.
export function countStates(rows) {
  return Object.keys(CHECK_STATES)
    .map((s) => [s, rows.filter((r) => r.state === s)])
    .filter(([, r]) => r.length)
    .map(([s, r]) => [s, r[0].label, r.length])
}

// A run its user stopped has no verdict: only a part was checked.
export const isStopped = (run) => run.status === 'cancelled'

// "3 of 7 pages checked", '' when the run does not say.
export function stoppedText(run, t) {
  const { checked, total } = run.kpis?.crawl?.pages || {}
  if (!checked) return ''
  return checked < total ? t('chk.stoppedOf', { n: checked, total }) : t(checked === 1 ? 'chk.stoppedAt1' : 'chk.stoppedAt', { n: checked })
}

// One line for the list of runs: what came out. '' when the run brought nothing to say it with.
export function outcomeText(run, t, num = String) {
  if (isStopped(run)) return [stoppedText(run, t), resultText({ ...run, passed: 0, failed: 0 }, t, num)].filter(Boolean).join(' · ')
  return resultText(run, t, num)
}

function resultText(run, t, num) {
  const { rps, error_pct: err, severity_counts: found, scores } = run.kpis || {}
  if (rps != null) return t('runs.kpiLoad', { rps: num(rps, Number(rps) < 10 ? 1 : 0), err: num(err || 0, 1) })
  if (run.suite === 'lighthouse')
    return PARTS.filter((k) => scores && scores[k] != null)
      .map((k) => `${t('chk.score.' + k)} ${scores[k]}`)
      .join(' · ')
  if (found && ['accessibility', 'security', 'basecheck'].includes(run.suite)) {
    const list = [...SEVERE, 'medium', 'low'].filter((k) => found[k]).map((k) => `${found[k]} ${t('sev.' + k).toLowerCase()}`)
    return list.join(' · ') || (run.status === 'passed' ? t('chk.found0') : '')
  }
  const [passed, failed] = [Number(run.passed) || 0, Number(run.failed) || 0]
  return passed + failed ? t('chk.passedList', { n: passed, total: passed + failed }) : ''
}

const plural = (t, key, n) => t(n === 1 ? key + '1' : key, { n })

// Pages of the website the search left out, so nobody takes the list for the whole website.
function leftOut(crawl, t) {
  if (!crawl) return ''
  return [
    crawl.stopped && t('chk.stopped'),
    crawl.similar > 0 && plural(t, 'chk.similar', crawl.similar),
    crawl.excluded > 0 && plural(t, 'chk.excluded', crawl.excluded),
    crawl.depth > 0 && plural(t, 'chk.depth', crawl.depth),
    crawl.truncated && !crawl.stopped && t('chk.more'),
  ]
    .filter(Boolean)
    .map((s) => '. ' + s)
    .join('')
}

// Links the search could not open, those nobody can open first; null when there are none. total can be more than the list holds.
export function unopenedLinks(run, t) {
  const { closed = 0, error = 0, links = [] } = run.kpis?.crawl?.unopened || {}
  if (!closed && !error) return null
  const label = [error > 0 && t('chk.unreached', { n: error }), closed > 0 && t('chk.signin', { n: closed })].filter(Boolean).join(', ')
  const list = [...links]
    .sort((a, b) => (a.state === 'closed') - (b.state === 'closed'))
    .map((l) => ({
      url: shortUrl(l.url),
      why:
        l.state === 'closed'
          ? t('chk.whySignin')
          : l.status === 404 || l.status === 410
            ? t('chk.whyMissing')
            : l.status
              ? t('chk.whyStatus', { status: l.status })
              : t('chk.whyNone'),
    }))
  return { total: closed + error, label, list, rest: closed + error - list.length }
}

// One sentence on what was tested.
export function testedText(run, checks, t) {
  const kpis = run.kpis || {}
  if (run.suite === 'load') {
    const p = kpis.params
    if (!p) return ''
    const what = p.plan ? t('chk.t.plan') : p.path && p.path !== '/' ? t('chk.t.path', { path: p.path }) : t('chk.t.home')
    return p.threads == null ? what : t('chk.t.load', { what, threads: p.threads, duration: p.duration })
  }
  if (!checks) return ''
  const pages = plural(
    t,
    'chk.pages',
    new Set(
      checks
        .filter((c) => !isStopped(run) || c.state !== 'skipped')
        .map((c) => c.url)
        .filter(Boolean),
    ).size || 1,
  )
  if (run.suite === 'lighthouse') return t('chk.t.seo.' + (kpis.form_factor === 'desktop' ? 'desktop' : 'mobile'), { pages }) + leftOut(kpis.crawl, t)
  if (run.suite === 'accessibility') return t('chk.t.a11y', { pages }) + leftOut(kpis.crawl, t)
  if (run.suite === 'basecheck') return t('chk.t.basecheck', { pages })
  if (run.suite === 'security') return t(checks.some((c) => /Active$/.test(c.name)) ? 'chk.t.scanActive' : 'chk.t.scan')
  if (run.suite === 'scope') return t('chk.t.scope', { pages })
  if (run.suite === 'custom') return plural(t, 'chk.t.custom', checks.length)
  return t(run.suite === 'e2e' ? 'chk.t.e2e' : 'chk.t.smoke')
}
