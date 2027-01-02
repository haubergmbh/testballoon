// The one number of a section tile on the overview. Pure; built from the view of the result page.
import { rate, scalePosition } from './rating.js'
import { RISK_LIMIT } from './findingsresult.js'

const ZONE = { down: 0, warn: 1, ok: 2 }

// Marker in the third of its state, so the scale never contradicts the light. share: 0 = left edge, 1 = right edge.
export function zonePosition(state, share) {
  if (!Object.hasOwn(ZONE, state)) return null
  return Math.round(((ZONE[state] + Math.max(0.05, Math.min(0.95, share))) / 3) * 1000) / 10
}

const positionOf = (state, value, limit) => zonePosition(state, rate(value, limit) === state ? (scalePosition(value, limit) * 3) / 100 - ZONE[state] : 0.5)

// The part that decided the light. When all is well: the lowest score, or the last rated part.
function decisive(key, view) {
  if (view.lead) return view.lead
  const parts = view.parts.filter((p) => p.state === view.state)
  if (view.state !== 'ok') return parts.find((p) => p.note) || parts[0]
  return key === 'seo' ? [...parts].sort((a, b) => a.raw - b.raw)[0] : parts[parts.length - 1]
}

// {value, unit, label, position} or null when the run has nothing to show. key: result model of the section.
export function tileOf(key, run, view, t) {
  if (!Object.hasOwn(ZONE, view.state) || !view.parts.length) return null
  if (key === 'qa') {
    const total = run.passed + run.failed
    const flaky = view.parts.find((p) => p.key === 'flaky')
    const share = view.state === 'warn' ? (flaky && flaky.raw ? 1 - flaky.raw / total : 0.5) : run.passed / total
    return { value: run.passed, unit: t('tile.of', { n: total }), label: t('tile.passed'), position: zonePosition(view.state, share) }
  }
  if (view.risk != null) {
    const part = view.parts.find((p) => p.key === { down: 'severe', warn: 'medium', ok: 'severe' }[view.state])
    return part ? { value: part.raw, unit: '', label: part.label, position: positionOf(view.state, view.risk, RISK_LIMIT) } : null
  }
  const part = decisive(key, view)
  return part ? { value: part.value, unit: part.unit || '', label: part.label, position: positionOf(view.state, part.raw, part.limit) } : null
}

// Lowest availability of the running checks. The light also depends on certificates and speed, so it picks the third.
export function monitorTile(checks, state) {
  const ups = checks.filter((c) => !c.paused && c.up != null).map((c) => Number(c.up))
  if (!ups.length) return null
  const up = Math.min(...ups)
  return { up, several: ups.length > 1, position: zonePosition(state, (up - 90) / 10) }
}
