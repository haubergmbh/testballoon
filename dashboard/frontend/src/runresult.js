// Result models of the sections without their own findings scan: load test and QA. Pure.
import { rate, worst } from './rating.js'
import { looksBlocked } from './loadlive.js'

// Our own limits. The error limit of the run wins, so the light never contradicts pass or fail.
const MAX_ERROR_PCT = 5
const GOOD_ERROR_PCT = 1
// Below this a single failed request already exceeds 5 %, so good values prove nothing.
export const MIN_SAMPLES = 20
export const ERROR_LIMIT = { good: GOOD_ERROR_PCT, poor: MAX_ERROR_PCT }
export const RESPONSE_LIMIT = { good: 1000, poor: 3000 }

// How the tested site answers one place: the state and what decided it. Errors win when both are equally bad.
export function siteLight(values) {
  const errors = rate(values.error_pct, ERROR_LIMIT)
  const response = rate(values.avg_ms, RESPONSE_LIMIT)
  const state = worst([errors, response])
  return { state, key: state === 'ok' || state === 'unknown' ? 'live.site.' + state : `live.site.${errors === state ? 'errors' : 'slow'}.${state}` }
}

export function loadResult(run) {
  const kpis = (run && run.kpis) || {}
  if (kpis.samples == null) return { state: 'unknown', headline: 'res.h.unknown', parts: [], advice: [] }
  if (Number(kpis.samples) === 0) return { state: 'down', headline: 'load.h.noAnswer', parts: [], advice: ['errors'] }
  const poor = Number(kpis.max_error_pct ?? MAX_ERROR_PCT)
  const errorLimit = { good: Math.min(GOOD_ERROR_PCT, poor), poor }
  const parts = [
    { key: 'errors', value: kpis.error_pct, limit: errorLimit, state: rate(kpis.error_pct, errorLimit) },
    { key: 'response', value: kpis.avg_ms, limit: RESPONSE_LIMIT, state: rate(kpis.avg_ms, RESPONSE_LIMIT) },
    { key: 'throughput', value: kpis.rps, state: '' }, // depends on the number of users, so it is not rated
  ].filter((p) => p.value != null)
  const rated = parts.filter((p) => p.state)
  const state = rated.length ? worst(rated.map((p) => p.state)) : 'unknown'
  if (Number(kpis.samples) < MIN_SAMPLES && state !== 'down') {
    return { state: 'unknown', headline: 'load.h.few', parts: parts.map((p) => ({ ...p, state: '' })), advice: ['few'] }
  }
  const reason = rated.find((p) => p.state === state)
  const blocked = (kpis.zones || []).some((z) => looksBlocked(z.codes, z.samples))
  return {
    state,
    parts,
    advice: [...(blocked ? ['blocked'] : []), ...rated.filter((p) => ['warn', 'down'].includes(p.state)).map((p) => p.key)],
    headline: state === 'unknown' ? 'res.h.unknown' : state === 'ok' ? 'load.h.ok' : `load.h.${reason.key}.${state}`,
  }
}

// What the browser noted on the pages while the tests ran (runner/suites/_fixtures.mjs), one item per kind, the worst first.
// It never fails a test, so it is yellow at most; what comes from another website or has no effect is a note.
const PAGE_ERRORS = ['server', 'missing', 'script', 'console', 'warning']
const errorKind = (f) => {
  if (f.tool === 'network') return f.severity === 'high' ? 'server' : 'missing'
  return /Uncaught JS error/.test(f.name) ? 'script' : /Console warning/.test(f.name) ? 'warning' : 'console'
}
export const isPageError = (f) => f.tool === 'network' || f.tool === 'console'

export function pageErrors(findings) {
  const groups = new Map()
  for (const f of findings || []) {
    if (!f || f.hidden || !isPageError(f)) continue
    const key = errorKind(f)
    const g = groups.get(key) || { key, state: 'info', ids: [], urls: new Set(), details: new Set() }
    if (['critical', 'high', 'medium'].includes(f.severity) && !/third-party/.test(f.name)) g.state = 'warn'
    g.ids.push(f.id)
    if (f.url) g.urls.add(f.url)
    if (f.detail) g.details.add(String(f.detail).split('\n')[0])
    groups.set(key, g)
  }
  const rank = (g) => (g.state === 'warn' ? 0 : PAGE_ERRORS.length) + PAGE_ERRORS.indexOf(g.key)
  return [...groups.values()].sort((a, b) => rank(a) - rank(b)).map((g) => ({ ...g, urls: [...g.urls], details: [...g.details] }))
}

export function qaResult(run, findings) {
  const { passed = 0, failed = 0, status, kpis } = run || {}
  if (!(passed + failed > 0)) return { state: 'unknown', headline: 'res.h.unknown', parts: [] }
  const flaky = kpis && kpis.flaky
  const errors = pageErrors(findings).filter((e) => e.state === 'warn').length
  const parts = [
    { key: 'failed', value: failed, state: failed ? 'down' : 'ok' },
    ...(flaky == null ? [] : [{ key: 'flaky', value: flaky, state: flaky ? 'warn' : 'ok' }]),
    ...(errors ? [{ key: 'errors', value: errors, state: 'warn' }] : []),
    { key: 'passed', value: passed, state: '' },
  ]
  if (!failed && status === 'failed') return { state: 'down', headline: 'qa.h.runFailed', parts }
  const state = worst(parts.map((p) => p.state).filter(Boolean))
  return { state, headline: state === 'warn' && !flaky ? 'qa.h.errors' : 'qa.h.' + state, parts }
}
