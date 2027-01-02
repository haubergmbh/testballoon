// Lighthouse: performance, SEO and best practices of the target, the given pages and, up to max_urls, pages found by following
// links. The figures of the run are those of the target, so runs stay comparable; the pages add their scores in kpis.pages and
// their findings. Accessibility is left to axe.
import { chromium } from 'playwright'
import lighthouse from 'lighthouse'
import { createServer } from 'node:net'
import {
  LH_CATEGORIES,
  lhVersion,
  lhShapeOk,
  extractScores,
  scoreParts,
  extractCWV,
  evaluateBudgets,
  opportunityFindings,
  countSeverities,
  pageErrorFinding,
} from '../lib/lh-shape.mjs'
import { findPages, MAX_FOUND } from '../lib/find-pages.mjs'
import { isGate } from '../lib/page-state.mjs'
import { depthProblem, excludeProblem } from '../lib/page-rules.mjs'
import { NO_STOP } from '../lib/stop.mjs'
import { browserMeta, httpsUrl, pagesProblem, writeResult } from './util.mjs'

// Lighthouse 13 rejects its former pwa category; saved settings may still name it.
const RETIRED = ['pwa']
const UPLOAD_MS = 40_000 // kept free at the end of the run's time
const PAGE_MS = 60_000 // a page that has not been measured yet is expected to need this

function validate(params, job) {
  if (!httpsUrl(job.target_url)) return 'target must be https'
  if (params.form_factor && !['mobile', 'desktop'].includes(params.form_factor)) return 'form_factor must be mobile or desktop'
  if (params.categories && !(Array.isArray(params.categories) && params.categories.every((c) => LH_CATEGORIES.includes(c) || RETIRED.includes(c)))) {
    return 'unknown category'
  }
  if (params.budgets && (typeof params.budgets !== 'object' || Array.isArray(params.budgets))) return 'budgets must be an object'
  if (params.max_urls !== undefined && !(Number.isInteger(params.max_urls) && params.max_urls >= 1 && params.max_urls <= MAX_FOUND)) {
    return `max_urls must be 1..${MAX_FOUND}`
  }
  if (params.limit_s !== undefined && !(Number.isInteger(params.limit_s) && params.limit_s >= 60 && params.limit_s <= 36000)) return 'limit_s must be 60..36000'
  return depthProblem(params.max_depth) || excludeProblem(params.exclude) || pagesProblem(params.urls, job.target_url)
}

// A free local port for the DevTools endpoint (bound to 127.0.0.1 by Chromium).
function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer()
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => res(port))
    })
    srv.on('error', rej)
  })
}

async function measure(url, formFactor, only, log) {
  const port = await freePort()
  const browser = await chromium.launch({ args: [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'] })
  try {
    const res = await lighthouse(url, {
      port,
      output: 'json',
      logLevel: 'error',
      onlyCategories: only,
      formFactor,
      screenEmulation:
        formFactor === 'desktop'
          ? { mobile: false, width: 1350, height: 940, deviceScaleFactor: 1, disabled: false }
          : { mobile: true, width: 412, height: 823, deviceScaleFactor: 1.75, disabled: false },
    })
    return res && res.lhr
  } catch (e) {
    log(`lighthouse failed for ${url}: ${e.message}`)
    return null
  } finally {
    await browser.close()
  }
}

async function search(options) {
  const browser = await chromium.launch()
  try {
    return await findPages({ browser, ...options })
  } catch (e) {
    options.log(`search for pages stopped: ${e.message}`)
    return { urls: [], similar: 0, excluded: 0, unopened: { closed: 0, error: 0, links: [] }, more: false }
  } finally {
    await browser.close()
  }
}

async function run({ job, outDir, log, stop = NO_STOP, step = () => {} }) {
  const start = Date.now()
  const formFactor = job.params.form_factor === 'desktop' ? 'desktop' : 'mobile'
  const picked = (job.params.categories || []).filter((c) => LH_CATEGORIES.includes(c))
  const only = picked.length ? picked : [...LH_CATEGORIES]
  const startPage = new URL(job.target_url).href // https://a.example and https://a.example/ are one page
  const urls = [...new Set(job.params.urls || [])].filter((url) => new URL(url).href !== startPage)
  const { max_urls: most = 1, max_depth: depth = 0, exclude = [], limit_s: limit } = job.params
  const deadline = limit ? start + limit * 1000 - UPLOAD_MS : Infinity
  // With a search the number of pages is known only after it.
  step('page', { page: job.target_url, i: 1, of: most > urls.length + 1 ? undefined : urls.length + 1 })
  const orStop = (work) => Promise.race([work, stop.now]) // a page being measured is given up
  const lhr = await orStop(measure(job.target_url, formFactor, only, log))
  if (stop.stopped) throw new Error('stopped before the first page was measured')
  const kpisEmpty = { scores: {}, cwv: {}, form_factor: formFactor }
  if (!lhShapeOk(lhr)) {
    writeResult(outDir, {
      suite: 'lighthouse',
      stage: 'lighthouse',
      passed: 0,
      failed: 1,
      skipped: 0,
      duration_ms: Date.now() - start,
      artifact_keys: [],
      findings: [],
      severity_counts: {},
      kpis: kpisEmpty,
      tool_versions: lhVersion(lhr) ? { lighthouse: lhVersion(lhr) } : {},
      schema_ok: false,
    })
    return
  }
  const scores = extractScores(lhr, only)
  const cwv = extractCWV(lhr)
  const pageError = pageErrorFinding(lhr, job.target_url)
  const findings = []
  let failed = 0
  const rate = (report, url, itsScores, itsCwv) => {
    const error = pageErrorFinding(report, url)
    const budget = error ? [error] : evaluateBudgets(itsScores, itsCwv, job.params.budgets || {}, url)
    failed += budget.length
    findings.push(...budget, ...(error ? [] : opportunityFindings(report, url)))
  }
  rate(lhr, job.target_url, scores, cwv)
  const pages = []
  let crawl = null
  // The website sends everybody to its sign-in page, so that is all that was measured.
  const gated = (report, url) => isGate((report && (report.finalDisplayedUrl || report.finalUrl)) || '', url)
  let loginOnly = !pageError && gated(lhr, job.target_url)
  if (!pageError) {
    if (most > 1) {
      const found = await search({ given: [job.target_url, ...urls], most, depth, exclude, deadline, stop, log, step })
      urls.push(...found.urls)
      crawl = {
        similar: found.similar,
        excluded: found.excluded,
        unopened: found.unopened,
        truncated: found.more,
        ...(depth ? { depth } : {}),
        ...(stop.stopped ? { truncated: true, stopped: true } : {}),
      }
    }
    let slowest = 0
    for (const [i, url] of urls.entries()) {
      const begin = Date.now()
      const leave = () => {
        pages.push(...urls.slice(i).map((late) => ({ url: late, scores: {} })))
        crawl = { ...crawl, truncated: true, ...(stop.stopped ? { stopped: true } : {}) }
      }
      if (stop.stopped || begin + (slowest || PAGE_MS) >= deadline) {
        if (!stop.stopped) step('late')
        leave()
        break
      }
      step('page', { page: url, i: i + 2, of: urls.length + 1 })
      const report = await orStop(measure(url, formFactor, only, log))
      if (stop.stopped) {
        leave()
        break
      }
      slowest = Math.max(slowest, Date.now() - begin)
      const ok = lhShapeOk(report)
      const its = ok ? extractScores(report, only) : {}
      if (ok) {
        rate(report, url, its, extractCWV(report))
        if (!gated(report, url)) loginOnly = false
      } else {
        failed += 1
        step('error', { page: url })
      }
      pages.push({ url, scores: its, ...(!ok || pageErrorFinding(report, url) ? { error: true } : {}) })
    }
  }
  writeResult(outDir, {
    suite: 'lighthouse',
    stage: 'lighthouse',
    passed: pageError ? 0 : 1 + pages.filter((p) => Object.keys(p.scores).length).length,
    failed,
    skipped: 0,
    duration_ms: Date.now() - start,
    artifact_keys: [],
    findings,
    severity_counts: countSeverities(findings),
    kpis: {
      scores,
      score_parts: scoreParts(lhr, only),
      cwv,
      form_factor: formFactor,
      ...(pages.length ? { pages } : {}),
      ...(crawl ? { crawl } : {}),
      ...(loginOnly ? { login_only: true } : {}),
    },
    tool_versions: { lighthouse: lhVersion(lhr) },
    tool_meta: browserMeta(),
    schema_ok: true,
  })
}

export default { validate, run }
