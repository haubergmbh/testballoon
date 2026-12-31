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

export function qaResult(run) {
  const { passed = 0, failed = 0, status, kpis } = run || {}
  if (!(passed + failed > 0)) return { state: 'unknown', headline: 'res.h.unknown', parts: [] }
  const flaky = kpis && kpis.flaky
  const parts = [
    { key: 'failed', value: failed, state: failed ? 'down' : 'ok' },
    ...(flaky == null ? [] : [{ key: 'flaky', value: flaky, state: flaky ? 'warn' : 'ok' }]),
    { key: 'passed', value: passed, state: '' },
  ]
  if (!failed && status === 'failed') return { state: 'down', headline: 'qa.h.runFailed', parts }
  const state = worst(parts.map((p) => p.state).filter(Boolean))
  return { state, headline: 'qa.h.' + state, parts }
}
