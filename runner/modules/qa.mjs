// QA, in two forms. params.spec: one library spec (Playwright test), checked again here with the rules of the dashboard
//. params.suite: one of our own suites in suites/. Both can photograph the site afterwards.
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { capture, DEVICES, normUrl } from '../lib/capture.mjs'
import { explore, isAction, isPersonal, isVariantOrFile, onlyIf, PAUSE_MS, readsOnly } from '../lib/explore.mjs'
import { newPatience } from '../lib/patience.mjs'
import { CrawlRefused, maskSecret, roleSessions, rolesProblem, saveSessions, secretsOf, signOut, usableIdentities } from '../lib/login.mjs'
import { collectTests, deriveStats, playwrightVersion, schemaOkForReport } from '../lib/pw-contract.mjs'
import { depthProblem, excludeProblem } from '../lib/page-rules.mjs'
import { NO_STOP } from '../lib/stop.mjs'
import { browserMeta, countSeverities, httpsUrl, MAX_PAGES, writeResult } from './util.mjs'

const NODE_MODULES = fileURLToPath(new URL('../node_modules', import.meta.url))
const STEP_REPORTER = fileURLToPath(new URL('../lib/step-reporter.mjs', import.meta.url))
const SPEC_FIXTURES = fileURLToPath(new URL('../lib/spec-fixtures.cjs', import.meta.url))
const PW_CLI = join(NODE_MODULES, '@playwright', 'test', 'cli.js')
const SUITES_DIR = fileURLToPath(new URL('../suites', import.meta.url))
const SUITES = ['smoke', 'journey', 'scope']
const APPS = ['', 'moodle', 'wordpress']
const MAX_BYTES = 102400
const MAX_CRAWL = 500 // pages; a given list may be longer
// Kept free at the end of the run's time for the upload.
const UPLOAD_S = 40
const CRAWL_SHARE = 2 / 3 // of the time for finding the pages, the rest for their pictures (db/pagelib.py)

// Same rules and texts as db/speclib.py validate(). They catch mistakes; a test is still code that must be trusted.
const GAP = String.raw`(?:\s|\/\*(?:[^*]|\*(?!\/)){0,500}\*\/|\/\/[^\n]{0,500}\n)*`
const IMPORTS = [new RegExp(`\\bfrom${GAP}['"]([^'"]+)['"]`, 'g'), new RegExp(`(?:^|[;}]|\\*/)[^\\S\\n]*import${GAP}['"]([^'"]+)['"]`, 'gm')]
const REQUIRE = new RegExp(`\\brequire${GAP}\\(`)
const DYNAMIC_IMPORT = new RegExp(`\\bimport${GAP}\\(`)
export function specProblem(spec) {
  const s = String(spec || '').trim()
  if (!s) return 'empty spec'
  if (Buffer.byteLength(s) > MAX_BYTES) return 'spec too large (max 100 KB)'
  if (!s.includes('@playwright/test')) return 'not a Playwright test (missing @playwright/test import)'
  if (!/\btest\s*[.(]/.test(s)) return 'no test() found'
  for (const m of IMPORTS.flatMap((re) => [...s.matchAll(re)])) {
    if (!(m[1] === '@playwright/test' || m[1].startsWith('@playwright/'))) return `disallowed import: ${m[1]}`
  }
  if (REQUIRE.test(s)) return 'require() is not allowed'
  if (DYNAMIC_IMPORT.test(s)) return 'dynamic import() is not allowed'
  if (/\beval\s*\(/.test(s)) return 'eval() is not allowed'
  if (/\bgetBuiltinModule\b/.test(s)) return 'getBuiltinModule() is not allowed'
  return ''
}

function validate(params, job) {
  if (!httpsUrl(job.target_url)) return 'target must be https'
  const {
    suite,
    app = '',
    devices = [],
    urls = [],
    max_urls: maxUrls = 20,
    limit_s: limit = 900,
    dims = [],
    scope_prefix: prefix = '',
    roles = ['student'],
  } = params
  const origin = new URL(job.target_url).origin
  const onSite = (u) => {
    try {
      return new URL(u).origin === origin
    } catch {
      return false
    }
  }
  if (!APPS.includes(app)) return 'unknown app'
  if (!Array.isArray(devices) || devices.some((d) => !Object.hasOwn(DEVICES, d))) return 'unknown device'
  if (!Array.isArray(urls) || urls.length > MAX_PAGES || !urls.every(onSite)) return 'urls must be pages of the target'
  if (prefix && !onSite(prefix)) return 'scope_prefix must be on the target'
  const most = Math.max(MAX_CRAWL, urls.length)
  if (!(Number.isInteger(maxUrls) && maxUrls >= 1 && maxUrls <= most)) return `max_urls must be 1..${most}`
  if (!(Number.isInteger(limit) && limit >= 60 && limit <= 36000)) return 'limit_s must be 60..36000'
  if (!Array.isArray(dims) || dims.some((d) => typeof d?.param !== 'string' || !Array.isArray(d.values))) return 'invalid dims'
  if (rolesProblem(roles)) return 'unknown role'
  if (suite === undefined) return specProblem(params.spec) || excludeProblem(params.exclude)
  if (!SUITES.includes(suite)) return 'unknown suite'
  if (params.crawl !== undefined && (params.crawl !== true || suite !== 'scope')) return 'crawl needs the scope suite'
  if (params.shots !== undefined && (params.shots !== true || !params.crawl || params.roles?.length > 1)) return 'shots needs a crawl of one role or account'
  return depthProblem(params.max_depth) || excludeProblem(params.exclude) || (suite === 'scope' && !urls.length ? 'scope needs urls' : '')
}

// Specs with their tests (the spec carries the title, the test its project and results).
function specTests(node, out = []) {
  for (const spec of (node && node.specs) || []) for (const t of spec.tests || []) out.push({ spec, t })
  for (const child of (node && node.suites) || []) specTests(child, out)
  return out
}

// What the browser reported during our own suites (suites/_fixtures.mjs), each problem once.
export function clientFindings(report) {
  const found = new Map()
  for (const t of collectTests(report)) {
    for (const a of (t.results || []).flatMap((r) => r.attachments || [])) {
      if (a.name !== 'client-findings' || typeof a.body !== 'string') continue
      for (const f of JSON.parse(Buffer.from(a.body, 'base64').toString('utf8'))) {
        const key = `${f.tool}|${f.name}|${f.url}|${f.reference}`
        if (!found.has(key)) found.set(key, f)
      }
    }
  }
  return [...found.values()]
}

// What each role got to see (suites/scope.spec.mjs): {labels, pages: [{url, states: {role: open | closed | error}, findings: {role: n}}]}.
export function rolePages(report, roles) {
  const pages = new Map()
  for (const t of collectTests(report)) {
    const role = roles.length > 1 ? String(t.projectName || '').split('·')[1] : roles[0]
    const files = (t.results || []).at(-1)?.attachments || []
    const read = (name) =>
      files.filter((a) => a.name === name && typeof a.body === 'string').map((a) => JSON.parse(Buffer.from(a.body, 'base64').toString('utf8')))[0]
    const seen = read('page-state')
    if (!seen || !roles.includes(role)) continue
    const page = pages.get(seen.url) || { url: seen.url, states: {}, findings: {} }
    page.states[role] = seen.state
    // The refusal itself is no finding of the page.
    page.findings[role] = seen.state === 'closed' ? 0 : (read('client-findings') || []).filter((f) => f.severity !== 'info').length
    pages.set(seen.url, page)
  }
  return { labels: roles, pages: [...pages.values()] }
}

const STATES = { expected: 'ok', unexpected: 'failed', flaky: 'flaky', skipped: 'skipped' }
const messageOf = (error) => String((error && error.message) || '').replace(/\u001b\[[0-9;]*m/g, '')
const MAX_STEPS = 50

// Every test of the report, passed ones included: [{name, url, role, device, state, ms, note, steps}].
export function checksOf(report) {
  return specTests(report).map(({ spec, t }) => {
    const last = (t.results || []).at(-1) || {}
    const [device = '', role = ''] = String(t.projectName || '').split('·')
    const seen = (last.attachments || []).find((a) => a.name === 'page-state' && typeof a.body === 'string')
    const page = seen ? JSON.parse(Buffer.from(seen.body, 'base64').toString('utf8')) : null
    const url = page ? page.url : (/^reachable: (\S+)$/.exec(spec.title || '') || [])[1] || ''
    const state = STATES[t.status] || 'skipped'
    const steps = (last.steps || []).slice(0, MAX_STEPS).map((s) => ({ name: String(s.title || '').slice(0, 200), ...(s.error ? { failed: true } : {}) }))
    return {
      name: url ? '' : String(spec.title || 'test').slice(0, 200),
      url,
      role,
      device,
      ms: last.duration ?? null,
      state: state === 'ok' && page && page.state === 'closed' ? 'closed' : state,
      note: state === 'failed' ? messageOf(last.error).split('\n')[0].slice(0, 300) : '',
      ...(steps.length ? { steps } : {}),
    }
  })
}

// The address to show with a failure picture, '' when unknown. It comes from the test's process, so nothing in it is trusted:
// no credentials or fragment, and no query when it may carry a token or show a person.
export function shownAddress(raw) {
  if (typeof raw !== 'string' || !URL.canParse(raw)) return ''
  const u = new URL(raw)
  if (!/^https?:$/.test(u.protocol)) return ''
  const bare = isAction(u.href) || isPersonal(u.href)
  return `${u.origin}${u.pathname}${bare ? '' : u.search}`
}

function failurePages(attachments) {
  const note = attachments.find((a) => a.name === 'failure-pages' && typeof a.body === 'string')
  try {
    const urls = JSON.parse(Buffer.from(note?.body || '', 'base64').toString('utf8'))
    return Array.isArray(urls) ? urls : []
  } catch {
    return []
  }
}

// Pure: Playwright JSON report → result contract (+ files to upload). Exported for the unit tests.
export function reportToResult(report, workdir, durationMs, suite = 'custom') {
  const stats = report ? deriveStats(report) : { passed: 0, failed: 1, skipped: 0, duration: durationMs }
  const findings = []
  const shots = []
  const traces = []
  for (const { spec, t } of report ? specTests(report) : []) {
    const last = (t.results || []).at(-1) || {}
    if (t.status !== 'unexpected') continue
    const device = t.projectName && t.projectName !== 'desktop' ? `[${t.projectName}] ` : ''
    const title = `${device}${spec.title || 'test'}`.slice(0, 200)
    findings.push({ tool: 'playwright', severity: 'high', name: `Test failed: ${title}`, url: '', reference: '', detail: messageOf(last.error).slice(0, 1000) })
    const files = last.attachments || []
    const isShot = (a) => a.path && a.name === 'screenshot' && a.contentType === 'image/png'
    const pages = failurePages(files)
    // A page the test closed has a picture but no address: then none is named rather than a wrong one.
    const known = pages.length === files.filter(isShot).length
    for (const a of files) {
      if (!a.path) continue
      const rel = relative(join(workdir, 'out'), a.path)
      if (isShot(a)) shots.push({ file: rel, kind: 'failure', name: title, group_key: title, page_url: known ? shownAddress(pages.shift()) : '' })
      if (a.name === 'trace') traces.push({ file: rel, label: title.slice(0, 100) })
    }
  }
  if (suite !== 'custom') {
    findings.push(...clientFindings(report))
    // Out of time or a broken suite: Playwright notes that outside the tests.
    if (report?.errors?.length && !stats.failed) stats.failed = 1
  }
  const ver = report ? playwrightVersion(report) : null
  return {
    suite,
    stage: suite === 'custom' ? 'qa' : suite,
    passed: stats.passed,
    failed: stats.failed,
    skipped: stats.skipped,
    duration_ms: stats.duration || durationMs,
    artifact_keys: [],
    findings,
    severity_counts: countSeverities(findings),
    tool_versions: ver ? { playwright: ver } : {},
    tool_meta: browserMeta(),
    schema_ok: Boolean(report && schemaOkForReport(report)),
    checks: report ? checksOf(report) : [],
    _screenshots: shots,
    _traces: traces,
  }
}

const PLACEHOLDER = /(['"])\{\{(username|password)\}\}\1/

// Fill the quoted login placeholders with JSON string literals (no code injection through the values).
export function fillIdentity(spec, identity) {
  if (!identity) return String(spec)
  const val = { username: String(identity.username || ''), password: String(identity.password || '') }
  return String(spec).replace(/(['"])\{\{(username|password)\}\}\1/g, (_, _q, k) => JSON.stringify(val[k]))
}

// The sessions of a saved test, which runs once per identity. A test that signs in by itself gets the account filled in
// (fill), every other one starts signed in. Throws when an identity cannot do that: it would be tested as a guest.
export async function specSessions(spec, people, app, signIn) {
  if (PLACEHOLDER.test(spec)) {
    const role = people.find((p) => !p.username || !p.password)
    if (role) throw new Error(`the test signs in by itself, so ${role.label} needs a stored account`)
    return people.map((p) => ({ label: p.label, fill: p }))
  }
  const usable = usableIdentities(people, app)
  const missing = people.find((p) => !usable.some((u) => u.label === p.label))
  if (missing) throw new Error(`no login for ${missing.label}`)
  return signIn(usable)
}

// Pages that opened in the test but answered with a server error when they were photographed, e.g. a site that went into maintenance.
export function addMissed(result, missed) {
  const known = new Set((result.checks || []).filter((c) => c.state === 'failed').map((c) => c.url))
  const news = [...new Map(missed.map((m) => [m.url, m])).values()].filter((m) => !known.has(m.url))
  for (const { url, device, status } of news) {
    const note = status === 503 ? 'The site was not available, maybe in maintenance. Please run the test again.' : 'The page could not be photographed.'
    result.findings.push({ tool: 'playwright', severity: 'high', name: `Page answers with ${status}`, url, reference: '', detail: note })
    const failed = { state: 'failed', note: `Page answers with ${status}. ${note}` }
    const passed = (result.checks || []).filter((c) => c.url === url && ['ok', 'flaky'].includes(c.state))
    for (const c of passed) Object.assign(c, failed)
    if (!passed.length) result.checks?.push({ name: '', url, role: '', device, ms: null, ...failed })
    result.passed -= passed.length
    result.failed += passed.length || 1
  }
  const down = new Set(missed.map((m) => m.url))
  for (const p of result.kpis?.roles?.pages || []) {
    if (down.has(p.url)) for (const role of Object.keys(p.states)) if (p.states[role] === 'open') p.states[role] = 'error'
  }
  result.severity_counts = countSeverities(result.findings)
  if (result.kpis) Object.assign(result.kpis, { severity_counts: result.severity_counts, findings_total: result.findings.length })
  if (result.kpis?.pass_rate !== undefined) result.kpis.pass_rate = Math.round((result.passed / (result.passed + result.failed)) * 1e4) / 1e4
}

// One Playwright project per device, or per device and identity.
export function projectsOf(deviceKeys, sessions) {
  const one = (d, s) => ({
    name: s && sessions.length > 1 ? `${d}·${s.label}` : d,
    use: { ...DEVICES[d].use, ...(s?.state ? { storageState: s.state } : {}) },
    ...(s?.file ? { testMatch: s.file } : {}),
  })
  return deviceKeys.flatMap((d) => (sessions.length ? sessions.map((s) => one(d, s)) : [one(d)]))
}

// The test gets our `test`, which notes the pages it opens (lib/spec-fixtures.cjs). Same line numbers as before.
export const withFixtures = (spec) => String(spec).replace(/(\bfrom\s*)(['"])@playwright\/test\2/g, (_, from) => `${from}${JSON.stringify(SPEC_FIXTURES)}`)

// The pages a saved test opened, per test: [{device, urls, state}]. The test could have written these files itself, so only pages of
// the target count, without links that carry a token, change something or show other people.
export function visitedPages(dir, target, deviceKeys) {
  const { origin } = new URL(target)
  const usable = (u) => typeof u === 'string' && URL.canParse(u) && new URL(u).origin === origin && !isAction(u) && !isVariantOrFile(u) && !isPersonal(u)
  return readdirSync(dir).flatMap((name) => {
    try {
      const { device, urls, state } = JSON.parse(readFileSync(join(dir, name), 'utf8'))
      const pages = [...new Set(urls.filter(usable).map((u) => normUrl(u)))]
      return pages.length ? [{ device: deviceKeys.includes(device) ? device : deviceKeys[0], urls: pages, state: state || undefined }] : []
    } catch {
      return []
    }
  })
}

// Pictures of a saved test: first the pages it opened, with the session it ended with, then as a guest those the start page links to.
async function specPictures({ base, visited, missed }) {
  const shots = []
  const have = new Set()
  const gated = new Set()
  const ended = new Set()
  for (const { device, urls, state } of visited) {
    const seeds = urls.filter((u) => !have.has(`${u}|${device}`))
    if (!seeds.length) continue
    const taken = [...have].filter((k) => k.endsWith(`|${device}`)).length
    if (taken >= base.maxUrls) {
      ended.add('limit')
      continue
    }
    const out = await capture({
      ...base,
      deviceKeys: [device],
      maxUrls: base.maxUrls - taken,
      seeds,
      listOnly: true,
      storageState: state,
      leaveOut: isPersonal,
      gated,
      ended,
      missed,
    })
    for (const s of out) have.add(`${s.page_url}|${device}`)
    shots.push(...out)
  }
  const opened = shots.length
  // A page the test never opened may be broken without the test having failed.
  shots.push(...(await capture({ ...base, have, gated, ended, missed: [] })))
  const without = [...gated].filter((u) => !shots.some((s) => s.page_url === u)).length
  return {
    shots,
    about: {
      taken: shots.length,
      opened,
      ...(without ? { gated: without } : {}),
      ...(ended.size ? { ended: ['time', 'size', 'limit'].find((w) => ended.has(w)), most: base.maxUrls } : {}),
    },
  }
}

function notStarted(suite, name, message, start) {
  const findings = [{ tool: 'playwright', severity: 'high', name, url: '', reference: '', detail: String(message).split('\n')[0].slice(0, 300) }]
  return {
    suite,
    stage: suite === 'custom' ? 'qa' : suite,
    passed: 0,
    failed: 1,
    skipped: 0,
    duration_ms: Date.now() - start,
    artifact_keys: [],
    findings,
    severity_counts: countSeverities(findings),
    tool_versions: {},
    schema_ok: true,
  }
}

// Several roles without pictures compare a released area; a single role or account searches the whole website.
export const onlyArea = ({ roles, shots }) => (roles?.length || 0) > 1 && !shots

// Signed in, follow links and report what each role can open. Without roles the job names one stored account.
// shots: one role or account sees the whole site, not only an area, and every page it can open is photographed.
async function crawl({ job, sessions, as, deadline, start, stop, outDir, log, step }) {
  const { urls, roles, shots = false, max_urls: maxPages = MAX_CRAWL, max_depth: depth = 0, exclude = [] } = job.params
  const until = shots ? Date.now() + (deadline - Date.now()) * CRAWL_SHARE : deadline
  const patience = newPatience()
  const { pages, truncated, skipped, excluded, personal } = await explore({
    target: job.target_url,
    sessions,
    seeds: urls,
    area: onlyArea(job.params),
    maxPages,
    depth,
    exclude,
    deadline: until,
    stop,
    log,
    step,
    noPeople: shots,
    patience,
  })
  if (stop.stopped && !pages.length) throw new Error('stopped before the first page was opened')
  const broken = (p) => Object.values(p.states).includes('error')
  const findings = pages.filter(broken).map((p) => ({
    tool: 'playwright',
    severity: p.status >= 500 ? 'high' : 'medium',
    url: p.url,
    reference: p.parent,
    name: p.status ? `Page answers with ${p.status}` : 'Page does not open',
    detail: p.parent ? `Linked from ${p.parent}` : '',
  }))
  const failed = findings.filter((f) => f.severity === 'high').length
  const counts = countSeverities(findings)
  const [{ label, state }] = sessions
  const missed = []
  const pictures = !shots
    ? []
    : await capture({
        target: job.target_url,
        deviceKeys: ['desktop'],
        maxUrls: maxPages,
        listOnly: true,
        storageState: state,
        seeds: pages.filter((p) => p.states[label] === 'open').map((p) => p.url),
        parents: new Map(pages.filter((p) => p.parent).map((p) => [p.url, p.parent])),
        // The student is who the other tests photograph too; everybody else is compared with their own pictures.
        keyEnd: !roles ? `#@${as}` : as === 'student' ? '' : `#${as}`,
        guard: onlyIf(readsOnly),
        leaveOut: isPersonal,
        patience,
        pauseMs: PAUSE_MS,
        deadline,
        stop,
        outDir,
        log,
        step,
        missed,
      })
  const result = {
    suite: 'scope',
    stage: 'scope',
    passed: pages.length - failed,
    failed,
    skipped: 0,
    duration_ms: Date.now() - start,
    artifact_keys: [],
    findings,
    severity_counts: counts,
    tool_versions: {},
    schema_ok: pages.length > 0,
    kpis: {
      severity_counts: counts,
      findings_total: findings.length,
      crawl: {
        truncated,
        skipped,
        excluded,
        ...(depth ? { depth } : {}),
        ...(stop.stopped ? { stopped: true } : {}),
        ...(shots ? { as, shots: pictures.length, personal } : {}),
      },
      roles: { labels: sessions.map((s) => s.label), pages: pages.map(({ url, title, states }) => ({ url, title, states, findings: {} })) },
    },
    ...(shots ? { _screenshots: pictures } : {}),
  }
  result.passed -= new Set(missed.map((m) => m.url)).size // they were counted as opened
  addMissed(result, missed)
  return result
}

async function check({ job, workdir, outDir, log, stop = NO_STOP, step = () => {} }) {
  const start = Date.now()
  const { spec, suite, app = '', devices = [], urls = [], roles } = job.params
  const deadline = start + ((job.params.limit_s || 900) - UPLOAD_S) * 1000
  const identity = job.identity || {}
  const secrets = secretsOf(identity) // never leave the run: not in findings, and no trace, which would record filled values
  const mask = (text) => secrets.reduce(maskSecret, String(text))
  let sessions = []
  if (suite) {
    try {
      sessions = await saveSessions(usableIdentities(identity.identities, app), job.target_url, workdir, { noAdmin: job.params.crawl === true, step })
      if (roles) sessions = roleSessions(roles, sessions)
      if (job.params.crawl) {
        if (!roles && sessions.length !== 1) throw new Error('no account for the crawl')
        writeResult(
          outDir,
          await crawl({
            job,
            sessions: roles ? sessions : [{ ...sessions[0], label: 'account' }],
            as: sessions[0].label,
            deadline,
            start,
            stop,
            outDir,
            log,
            step,
          }),
        )
        return
      }
    } catch (e) {
      if (stop.stopped) throw e // nothing checked yet, and not a failed login
      writeResult(outDir, notStarted(suite, e instanceof CrawlRefused ? 'Crawl not started' : 'Login failed', mask(e.message), start))
      return
    }
  }
  if (!suite && identity.identities?.length) {
    try {
      const signIn = (usable) => saveSessions(usable, job.target_url, workdir, { step })
      sessions = (await specSessions(spec, identity.identities, app, signIn)).map((s, i) => ({ ...s, file: `library-${i}.spec.ts` }))
    } catch (e) {
      writeResult(outDir, notStarted('custom', 'Login failed', mask(e.message), start))
      return
    }
  }
  const deviceKeys = devices.length ? devices : suite || sessions.length ? ['desktop'] : []
  const reportFile = join(workdir, 'report.json')
  const env = { ...process.env }
  let testDir = SUITES_DIR
  const visitedDir = join(workdir, 'visited')
  if (suite) {
    env.TB_APP = app
    env.TB_URLS_FILE = join(workdir, 'urls.json')
    writeFileSync(env.TB_URLS_FILE, JSON.stringify([...new Set(urls.map((u) => normUrl(u)))].slice(0, job.params.max_urls || MAX_CRAWL)))
  } else {
    testDir = join(workdir, 'tests')
    mkdirSync(testDir)
    mkdirSync(visitedDir)
    if (job.params.capture) env.TB_VISITED_DIR = visitedDir
    symlinkSync(NODE_MODULES, join(workdir, 'node_modules'))
    const files = sessions.length ? sessions : [{ file: 'library.spec.ts', fill: identity.username ? identity : null }]
    for (const { file, fill } of files) writeFileSync(join(testDir, file), withFixtures(fillIdentity(spec, fill)), { mode: 0o600 })
  }
  const config = join(suite ? SUITES_DIR : workdir, 'playwright.config.mjs')
  const settings = {
    testDir,
    outputDir: join(outDir, 'pw'),
    workers: 1,
    timeout: 60_000,
    globalTimeout: Math.max(30_000, deadline - Date.now()),
    // Our own suites meet live sites: a short network problem must not read as a failure.
    ...(suite ? { testMatch: `${suite}.spec.mjs`, retries: 2, expect: { timeout: 15_000 } } : { retries: 0 }),
    reporter: [
      ['json', { outputFile: reportFile }],
      [STEP_REPORTER, { file: join(outDir, 'live.ndjson') }],
    ],
    ...(deviceKeys.length ? { projects: projectsOf(deviceKeys, sessions) } : {}),
    use: { baseURL: job.target_url, trace: secrets.length ? 'off' : suite ? 'on-first-retry' : 'retain-on-failure', screenshot: 'only-on-failure' },
  }
  if (suite) env.TB_CONFIG = JSON.stringify(settings)
  else writeFileSync(config, `export default ${JSON.stringify(settings)};\n`)
  await new Promise((resolve) => {
    const child = spawn(process.execPath, [PW_CLI, 'test', '--config', config], { cwd: workdir, env, stdio: ['ignore', 'ignore', 'pipe'] })
    child.stderr.on('data', (d) => log(mask(d.toString().trimEnd())))
    child.on('close', resolve)
    stop.now.then(() => child.kill('SIGINT')) // Playwright still writes its report then
  })
  let report = null
  try {
    report = JSON.parse(readFileSync(reportFile, 'utf8'))
  } catch (e) {
    log(`no playwright report: ${e.message}`)
  }
  const result = reportToResult(report, workdir, Date.now() - start, suite)
  if (stop.stopped && !result.checks.some((c) => c.state !== 'skipped')) throw new Error('stopped before the first page was checked')
  for (const f of result.findings) f.detail = mask(f.detail)
  for (const c of result.checks) {
    c.name = mask(c.name)
    c.note = mask(c.note)
    for (const s of c.steps || []) s.name = mask(s.name)
  }
  if (roles) {
    const total = result.passed + result.failed
    result.kpis = {
      severity_counts: result.severity_counts,
      findings_total: result.findings.length,
      ...(total ? { pass_rate: Math.round((result.passed / total) * 1e4) / 1e4 } : {}),
      roles: rolePages(report || {}, roles),
    }
  }
  if (job.params.capture) {
    const signedIn = sessions.find((x) => x.state)?.state
    const missed = []
    const base = {
      target: job.target_url,
      deviceKeys: deviceKeys.length ? deviceKeys : ['desktop'],
      maxUrls: job.params.max_urls || 20,
      dims: job.params.dims,
      scopePrefix: job.params.scope_prefix,
      deadline,
      stop,
      outDir,
      log,
      step,
      budget: { shots: 0, bytes: 0 },
      missed,
    }
    const given = { ...base, seeds: urls, listOnly: true, storageState: signedIn } // never follow links while signed in
    if (!suite) {
      const { shots, about } = await specPictures({
        base: { ...base, exclude: job.params.exclude },
        visited: visitedPages(visitedDir, job.target_url, base.deviceKeys),
        missed,
      })
      result._screenshots.push(...shots)
      const total = result.passed + result.failed
      result.kpis = {
        severity_counts: result.severity_counts,
        findings_total: result.findings.length,
        ...(total ? { pass_rate: Math.round((result.passed / total) * 1e4) / 1e4 } : {}),
        pictures: about,
      }
    } else if (suite === 'scope') result._screenshots.push(...(await capture(given)))
    else if (suite === 'journey' && signedIn && urls.length) {
      result._screenshots.push(...(await capture(given)))
      const seen = new Set(result._screenshots.map((x) => x.group_key))
      result._screenshots.push(...(await capture(base)).filter((x) => !seen.has(x.group_key)))
    } else result._screenshots.push(...(await capture({ ...base, seeds: urls })))
    addMissed(result, missed)
  }
  if (stop.stopped) result.kpis = { ...result.kpis, crawl: { given: true, stopped: true } } // given: the pages were listed, not found by links
  writeResult(outDir, result)
}

async function run(ctx) {
  try {
    await check(ctx)
  } finally {
    await signOut(ctx.job.target_url, ctx.workdir, ctx.log)
  }
}

export default { validate, run }
