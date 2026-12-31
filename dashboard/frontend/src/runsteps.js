// Live log of a run: the steps the runner reports, in words. No React, unit-tested in test/runsteps.test.mjs.
import { usersText } from './loadtest.js'
import { runCodeText } from './runerror.js'
import { optionalText } from './texts.js'
import { zoneName, zoneOf } from './zones.js'

// A step: { n, at, step, page?, role?, device?, title?, i?, of? }, of a waiting load test { n, at, step: 'wait', zone, state, need, ready }, of a source of a load test
// { n, at, step: 'load' | 'loadnow' | 'loadend' | 'loadfailed', source, users?, requests?, … }.
export const MAX_STEPS = 500 // as many as the dashboard keeps

const PROBLEMS = new Set(['error', 'retry', 'failed', 'late'])
const LOAD = new Set(['load', 'loadnow', 'loadend', 'loadfailed'])

// What one source of a load test says: its start, the numbers so far, the result or why there is none.
function loadWords(step, t) {
  const has = (key) => typeof step[key] === 'number'
  const [, no] = step.source.split('-')
  const away = step.step === 'load' && !has('connect_ms')
  return {
    what: t('step.' + step.step, { t: step.t }),
    about: [
      zoneName(t, zoneOf(step.source)) + (no ? ' (' + t('live.wait.source', { n: no }) + ')' : ''),
      has('users') && usersText(t, step.users),
      has('seconds') && t('step.seconds', step),
      has('requests') && t('step.requests', { requests: step.requests, errors: step.errors || 0 }),
      has('avg_ms') && has('p95_ms') && t('step.ms', step),
      away ? t('step.away') : has('connect_ms') && t('step.connect', step),
      step.why && optionalText(t, 'step.why.' + step.why),
      step.image && t('step.image', step),
    ].filter(Boolean),
    problem: away || step.step === 'loadfailed',
  }
}

// Adds what is new, each step once, and keeps the newest.
export function addSteps(old, incoming) {
  const last = old.length ? old[old.length - 1].n : 0
  const fresh = (incoming || []).filter((s) => s.n > last)
  return fresh.length ? [...old, ...fresh].slice(-MAX_STEPS) : old
}

// { what, about, problem } of a step; about = page or test, role, device and how far. Null for a step this version does not know.
export function stepWords(step, t) {
  if (step.step === 'wait') {
    const state = optionalText(t, 'live.wait.' + step.state)
    return (
      state && {
        what: zoneName(t, step.zone),
        about: [
          step.sources
            ? step.sources
                .map((s) => optionalText(t, 'live.wait.' + s))
                .filter(Boolean)
                .join(', ')
            : state,
          step.need > 1 && t('live.wait.of', step),
        ].filter(Boolean),
        problem: step.state === 'away',
      }
    )
  }
  if (LOAD.has(step.step)) return step.source ? loadWords(step, t) : null
  const what = optionalText(t, 'step.' + step.step)
  if (!what) return null
  const role = step.role && optionalText(t, 'step.role.' + step.role, step.role)
  return {
    what,
    about: [step.of > 1 && t('step.count', step), step.page || step.title, role, step.device !== 'desktop' && step.device].filter(Boolean),
    problem: PROBLEMS.has(step.step),
  }
}

// Without the lines that fall back to "is being queued" although the state of the sources was already known (older runs).
function withoutFallback(steps) {
  const known = {}
  return steps.filter((s) => {
    if (s.step !== 'wait') return true
    if (s.state === 'start' && !s.sources && known[s.zone]) return false
    known[s.zone] = s.state === 'start' && Boolean(s.sources)
    return true
  })
}

// The whole log, newest first: [{ key, at, what, about, problem }]. When the test was created, began and ended, and why, comes from its job.
export function logLines(log, t) {
  const line = (key, at, what, problem = false) => at && { key, at, what, about: [], problem }
  const steps = withoutFallback(log.steps)
    .map((s) => ({ key: s.n, at: s.at, waits: s.step === 'wait', ...stepWords(s, t) }))
    .filter((s) => s.what)
  const failed = !['succeeded', 'cancelled'].includes(log.status)
  return [
    line('created', log.created, t('step.created')),
    ...steps.filter((s) => s.waits),
    line('begun', log.started, t('step.begun')),
    ...steps.filter((s) => !s.waits),
    line('ended', log.finished, failed ? runCodeText(t, log.error_code) : t(log.status === 'cancelled' ? 'step.stopped' : 'step.done'), failed),
  ]
    .filter(Boolean)
    .reverse()
}

// 75 → "1:15", 3700 → "1:01:40".
export function elapsed(seconds) {
  const s = Math.max(0, Math.round(seconds))
  const [h, m, rest] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, String(s % 60).padStart(2, '0')]
  return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`
}
