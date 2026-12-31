// Traffic light shared by all sections. Pure: turns a value and its limits into a state.
// States: ok = good, warn = could be better, down = act now, unknown = no result. Unknown is never shown as good.
const WEIGHT = { ok: 0, unknown: 1, warn: 2, down: 3 }

// limit = { good, poor }: good > poor means higher is better, otherwise lower is better.
export function rate(value, limit) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return 'unknown'
  const v = Number(value)
  if (limit.good > limit.poor) return v >= limit.good ? 'ok' : v >= limit.poor ? 'warn' : 'down'
  return v <= limit.good ? 'ok' : v <= limit.poor ? 'warn' : 'down'
}

export function worst(states) {
  return states.reduce((a, b) => (WEIGHT[b] > WEIGHT[a] ? b : a), states[0] || 'unknown')
}

// Marker position in percent on a scale of three equal zones: act now, could be better, good.
export function scalePosition(value, { good, poor }) {
  const v = Number(value)
  const part = (from, to) => Math.max(0, Math.min(1, (v - from) / (to - from || 1)))
  let zones
  if (good > poor) zones = v < poor ? part(0, poor) : v < good ? 1 + part(poor, good) : 2 + part(good, 100)
  else zones = v > poor ? 1 - part(poor, poor * 2.5) : v > good ? 2 - part(good, poor) : 3 - part(0, good)
  return Math.round((zones / 3) * 1000) / 10
}
