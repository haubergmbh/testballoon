// Website monitoring: turns what the server stored about a check into a traffic light and texts. Pure.
import { worst } from './rating.js'
import { inLanguage, optionalText } from './texts.js'

const DAY = 86400
export const SLOW_IN_A_ROW = 3
// Certificates with a short life would never leave yellow with fixed days.
const certLimits = (days) => ({ poor: Math.min(14, days / 6), good: Math.min(30, days / 3) })

export function certOf(check, now) {
  if (check.cert_check === false || !check.cert_until) return { state: 'unknown', days: null }
  const days = Math.floor((check.cert_until - now) / DAY)
  const limit = certLimits((check.cert_until - check.cert_from) / DAY)
  return { state: days < limit.poor ? 'down' : days < limit.good ? 'warn' : 'ok', days }
}

// {state, key, vars}: key = the sentence of the state (mon.is.*). A check without a fresh result is never shown as good.
export function stateOf(check, now) {
  const no = (key) => ({ state: 'unknown', key, vars: {} })
  if (check.paused) return no('paused')
  if (check.limited) return no('limited')
  if (!check.proven) return no('unproven')
  if (check.resting) return no('resting')
  if (!check.last_at) return no('waiting')
  if (now - check.last_at > check.interval_s + (check.wait_s || check.interval_s) + 90) return no('stale')
  if (check.down_since) return { state: 'down', key: 'down', vars: { since: check.down_since, reason: check.down_reason } }
  if (check.fails) return { state: 'warn', key: check.wait_s > check.interval_s ? 'later' : 'failing', vars: { reason: check.last_reason } }
  const cert = certOf(check, now)
  if (cert.state === 'down') return { state: 'down', key: 'cert', vars: { n: cert.days } }
  if (check.slow >= SLOW_IN_A_ROW) return { state: 'warn', key: 'slow', vars: { ms: check.last_ms } }
  if (cert.state === 'warn') return { state: 'warn', key: 'cert', vars: { n: cert.days } }
  return { state: 'ok', key: 'ok', vars: {} }
}

// What one check looks at and what came out last: [{key, state, vars}] (texts mon.c.* and mon.r.*). A failed request stops at its
// reason, so everything behind it is unknown and never good. own: the reasons of the plugin's kind.
export function pointsOf(check, now, own = {}) {
  const fresh = !['paused', 'limited', 'unproven', 'resting', 'waiting', 'stale'].includes(stateOf(check, now).key)
  const reason = check.last_ok ? '' : check.last_reason || 'other'
  const answered = !reason || reason === 'text' || Object.hasOwn(own, reason)
  const point = (key, state, vars = {}) => ({ key, state: fresh ? state : 'unknown', vars })
  if (isSelf(check)) return [point('self', reason ? 'down' : 'ok', { reason })]
  const cert = certOf(check, now)
  return [
    point('answer', answered ? 'ok' : 'down', { status: check.last_status, reason: answered ? '' : reason }),
    check.contains && point('text', reason ? (reason === 'text' ? 'down' : 'unknown') : 'ok', { text: check.contains }),
    check.kind && point('kind', reason ? (Object.hasOwn(own, reason) ? 'down' : 'unknown') : 'ok', { reason: Object.hasOwn(own, reason) ? reason : '' }),
    point('time', reason ? 'unknown' : check.last_ms > check.slow_ms ? 'warn' : 'ok', { ms: reason ? null : check.last_ms, slow: check.slow_ms }),
    check.cert_check !== false && point('cert', reason === 'certificate' ? 'down' : cert.state, { n: cert.days }),
  ].filter(Boolean)
}

// The check of this dashboard; it is not one of the user's.
export const isSelf = (check) => check.kind === 'self'

// The verdict over all checks. Paused ones do not count; what is unknown does. A dashboard that only watches itself says
// nothing about a website, unless something is wrong with it.
export function verdictOf(checks, now) {
  const live = checks.filter((c) => !c.paused)
  const states = live.map((c) => stateOf(c, now).state)
  const alone = live.every(isSelf)
  if (alone && !states.some((s) => s === 'down' || s === 'warn')) return { state: 'unknown', key: 'none', n: 0, total: 0 }
  const state = worst(states)
  return { state, key: alone ? 'self' : state, n: states.filter((s) => s === state).length, total: states.length }
}

const URGENCY = ['down', 'warn', 'unknown', 'ok']

// What needs a look comes first; otherwise the order stays, the dashboard's own check last.
export function byUrgency(checks, now) {
  const rank = (c) => URGENCY.indexOf(stateOf(c, now).state)
  return [...checks].sort((a, b) => rank(a) - rank(b) || isSelf(a) - isSelf(b))
}

// Bands of the chart in milliseconds: outages, and stretches without any check. The running step is not over yet, so
// it is no gap; neither is the time before the first result.
export function bands(points, step, outages, now) {
  const from = points.length ? points[0].t : 0
  const down = outages.map((o) => [Math.max(o.started_at, from), o.ended_at || now]).filter(([a, b]) => b > from && b >= a)
  const gaps = []
  const first = points.findIndex((p) => p.n)
  points.forEach((p, i) => {
    if (p.n || first < 0 || i < first || p.t + step > now) return
    const last = gaps[gaps.length - 1]
    if (last && last[1] === p.t) last[1] = p.t + step
    else gaps.push([p.t, p.t + step])
  })
  const ms = (list) => list.map(([a, b]) => [a * 1000, b * 1000])
  return { down: ms(down), gaps: ms(gaps) }
}

// What the user typed, as path and query of the domain; '' when it belongs to another site.
export function pathOf(text, domain) {
  try {
    const url = new URL(text.trim() || '/', `https://${domain}/`)
    return url.protocol === 'https:' && url.host === domain && !url.username ? url.pathname + url.search : ''
  } catch {
    return ''
  }
}

// Why a check failed. Reasons of a plugin's kind bring their own text; without the plugin a neutral one stays.
export function reasonText(t, lang, kind, reason) {
  if (!reason) return ''
  const own = kind && kind.reasons[reason]
  if (own) return inLanguage(own, lang)
  return optionalText(t, 'mon.reason.' + reason, t('mon.reason.other'))
}
