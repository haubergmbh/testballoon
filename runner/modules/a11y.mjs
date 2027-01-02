// Accessibility: axe-core on the target and the given pages; fewer than max_urls, and it adds pages found by following links.
import { chromium } from 'playwright'
import { AxeBuilder } from '@axe-core/playwright'
import { axeShapeOk, axeVersion, normaliseViolations, pageErrorFinding } from '../lib/axe-shape.mjs'
import { findPages, MAX_FOUND } from '../lib/find-pages.mjs'
import { maskSecret, RECIPES, roleSessions, rolesProblem, saveSessions, secretsOf, signOut, usableIdentities } from '../lib/login.mjs'
import { depthProblem, excludeProblem } from '../lib/page-rules.mjs'
import { stateOf } from '../lib/page-state.mjs'
import { NO_STOP } from '../lib/stop.mjs'
import { browserMeta, countSeverities, httpsUrl, pagesProblem, writeResult } from './util.mjs'

const PRESETS = {
  wcag2a: ['wcag2a'],
  wcag21a: ['wcag2a', 'wcag21a'],
  wcag21aa: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
  wcag22aa: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
}

function validate(params, job) {
  if (!httpsUrl(job.target_url)) return 'target must be https'
  if (params.preset && !PRESETS[params.preset]) return 'unknown preset'
  if (params.max_urls !== undefined && !(Number.isInteger(params.max_urls) && params.max_urls >= 1 && params.max_urls <= MAX_FOUND)) {
    return `max_urls must be 1..${MAX_FOUND}`
  }
  if (params.app !== undefined && !Object.hasOwn(RECIPES, params.app)) return 'unknown app'
  if (params.limit_s !== undefined && !(Number.isInteger(params.limit_s) && params.limit_s >= 60 && params.limit_s <= 36000)) return 'limit_s must be 60..36000'
  if (params.roles !== undefined && (rolesProblem(params.roles) || !params.urls?.length)) return 'roles need pages'
  return depthProblem(params.max_depth) || excludeProblem(params.exclude) || pagesProblem(params.urls, job.target_url)
}

// Kept free at the end of the run's time for the upload.
const UPLOAD_S = 40

const norm = (u, base) => {
  const x = new URL(u, base)
  x.hash = ''
  return x.toString()
}

// The same problem seen by several roles is one finding.
function addNew(findings, more) {
  const key = (f) => `${f.name}|${f.url}|${f.reference}|${f.detail}`
  const known = new Set(findings.map(key))
  findings.push(...more.filter((f) => !known.has(key(f))))
}

// One check per page and visitor. The findings decide how good it is, here it only counts whether axe could look at it.
// Pages of the queue it never came to are listed as skipped.
export function checksOf(pages, byRole, queued = []) {
  const seen = pages.filter((p) => Object.keys(p.states).length)
  const left = queued.filter((url) => !seen.some((p) => p.url === url)).map((url) => ({ name: '', url, role: '', state: 'skipped' }))
  return [
    ...seen.flatMap(({ url, states, findings, rules = {} }) =>
      Object.entries(states).map(([role, state]) => ({
        name: '',
        url,
        role: byRole ? role : '',
        state: findings[role] != null ? 'ok' : { closed: 'closed', error: 'failed' }[state] || 'skipped',
        ...(findings[role] != null ? { rules: rules[role] } : {}),
      })),
    ),
    ...left,
  ]
}

// Three forms: public pages only; params.app with a login: the given pages with that account, everything else as a guest;
// params.roles: only the given pages, once per role.
async function check({ job, workdir, outDir, log, stop = NO_STOP, step = () => {} }) {
  const start = Date.now()
  const { preset, urls = [], roles, app = '', max_urls: most, max_depth: depth = 0, exclude = [], limit_s: limit } = job.params
  const deadline = limit ? start + (limit - UPLOAD_S) * 1000 : Infinity
  const tags = PRESETS[preset || 'wcag21aa']
  const origin = new URL(job.target_url).origin
  const identity = job.identity || {}
  let sessions = []
  let loginError = ''
  try {
    sessions = await saveSessions(usableIdentities(identity.identities, app), job.target_url, workdir, { step })
    if (roles) sessions = roleSessions(roles, sessions)
  } catch (e) {
    loginError = secretsOf(identity).reduce(maskSecret, String(e.message)).split('\n')[0].slice(0, 300)
  }
  // Without the login the public pages are still checked, the comparison of the roles is pointless.
  const given = loginError ? [] : [...new Set(urls.map((u) => norm(u)))]
  const guest = [{ label: 'guest' }]
  const queue = roles
    ? given.map((url) => ({ url, as: sessions, given: true }))
    : [
        { url: norm(job.target_url), as: guest },
        ...given.filter((u) => u !== norm(job.target_url)).map((url) => ({ url, as: sessions.length ? sessions.slice(0, 1) : guest, given: true })),
      ]
  const maxUrls = Math.max(queue.length, most || (given.length ? 0 : 10))
  const findings = loginError ? [{ tool: 'axe', severity: 'high', name: 'Login failed', url: '', reference: '', detail: loginError }] : []
  const versions = {}
  const pages = []
  let crawl = null
  let scanned = 0
  let shapeOk = true
  let pageError = null
  let truncated = false
  const browser = await chromium.launch()
  try {
    const contexts = new Map()
    const contextOf = async ({ label, state }) => {
      if (!contexts.has(label)) contexts.set(label, await browser.newContext(state ? { storageState: state } : {}))
      return contexts.get(label)
    }
    scan: for (const { url, as, given: isGiven, found } of queue) {
      // the pages found are added after the start page
      const seen = { url, states: {}, findings: {} }
      pages.push(seen)
      for (const visitor of as) {
        if (stop.stopped) {
          truncated = true
          break scan
        }
        if (Date.now() >= deadline) {
          truncated = true
          log('out of time, the remaining pages are not checked')
          step('late')
          break scan
        }
        const about = { page: url, role: visitor.state || roles ? visitor.label : '' }
        step('page', { ...about, i: pages.length, of: queue.length })
        const page = await (await contextOf(visitor)).newPage()
        try {
          const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
          if (pages.length === 1 && !roles) {
            pageError = pageErrorFinding(resp && resp.status(), url)
            if (pageError) {
              seen.states[visitor.label] = 'error'
              findings.push(pageError)
              break scan
            }
          }
          if (new URL(page.url()).origin !== origin) continue // redirected off-site: not ours to scan
          seen.states[visitor.label] = stateOf(url, resp?.status(), page.url())
          // With roles or a login, a sign-in or refusal page is not what was asked for.
          if ((roles || found || (isGiven && sessions.length)) && seen.states[visitor.label] !== 'open') {
            step(seen.states[visitor.label], about)
            continue
          }
          await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {}) // what scripts add belongs to the page
          const results = await new AxeBuilder({ page }).withTags(tags).analyze()
          scanned++
          const ver = axeVersion(results)
          if (ver) versions.axe_core = ver
          if (!axeShapeOk(results)) shapeOk = false
          const violations = normaliseViolations(results, url)
          seen.findings[visitor.label] = violations.length
          seen.rules = { ...seen.rules, [visitor.label]: (results.passes || []).length }
          addNew(findings, violations)
        } catch (e) {
          log(`scan failed for ${url}: ${e.message}`)
          seen.states[visitor.label] = 'error'
          step('error', about)
        } finally {
          await page.close()
        }
      }
      if (pages.length === 1 && !roles && queue.length < maxUrls) {
        // as a guest, never while signed in
        try {
          const more = await findPages({ browser, given: queue.map((q) => q.url), most: maxUrls, depth, exclude, deadline, stop, log, step })
          queue.push(...more.urls.map((u) => ({ url: u, as: guest, found: true })))
          if (stop.stopped) truncated = true
          crawl = { similar: more.similar, excluded: more.excluded, unopened: more.unopened, truncated: more.more, ...(depth ? { depth } : {}) }
        } catch (e) {
          log(`search for pages stopped: ${e.message}`)
        }
      }
    }
  } finally {
    await browser.close()
  }
  if (stop.stopped && !scanned) throw new Error('stopped before the first page was checked')
  const counts = countSeverities(findings)
  // An account that opens none of its pages checks nothing, although the start page went well.
  const locked = !roles && sessions.length > 0 && pages.length > 1 && !pages.slice(1).some((p) => p.states[sessions[0].label] === 'open')
  if (locked) {
    findings.push({ tool: 'axe', severity: 'high', name: 'The account cannot open the entered pages', url: '', reference: '', detail: '' })
    counts.high++
  }
  // The website sends everybody to its sign-in page, so that is all that was checked.
  const checked = pages.filter((p) => Object.keys(p.findings).length)
  const loginOnly = !roles && !pageError && checked.length > 0 && checked.every((p) => Object.values(p.states).every((s) => s === 'closed'))
  const passed = scanned > 0 && !pageError ? 1 : 0
  const failed = counts.critical + counts.high
  if (truncated && (crawl || stop.stopped)) crawl = { ...crawl, truncated: true, ...(stop.stopped ? { stopped: true } : {}) }
  writeResult(outDir, {
    suite: 'accessibility',
    stage: 'accessibility',
    passed,
    failed,
    skipped: 0,
    duration_ms: Date.now() - start,
    artifact_keys: [],
    findings,
    severity_counts: counts,
    checks: checksOf(
      pages,
      Boolean(roles),
      queue.map((q) => q.url),
    ),
    tool_versions: versions,
    tool_meta: browserMeta(),
    schema_ok: Boolean(pageError || (roles && loginError)) || (scanned > 0 && shapeOk),
    ...(roles
      ? {
          kpis: {
            severity_counts: counts,
            findings_total: findings.length,
            ...(crawl ? { crawl } : {}),
            roles: { labels: roles, truncated, pages: pages.filter((p) => Object.keys(p.states).length).map(({ rules, ...p }) => p) },
          },
        }
      : {}),
    ...((crawl || loginOnly) && !roles
      ? {
          kpis: {
            severity_counts: counts,
            findings_total: findings.length,
            ...(crawl ? { crawl } : {}),
            ...(loginOnly ? { login_only: true } : {}),
            ...(passed + failed ? { pass_rate: Math.round((passed / (passed + failed)) * 10000) / 10000 } : {}),
          },
        }
      : {}),
  })
}

async function run(ctx) {
  try {
    await check(ctx)
  } finally {
    await signOut(ctx.job.target_url, ctx.workdir, ctx.log)
  }
}

export default { validate, run }
