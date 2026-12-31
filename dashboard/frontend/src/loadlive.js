// Live values of a load test: adds up what the zones report every 2 seconds. No React, unit-tested in
// test/loadlive.test.mjs. A sample: { zone, t, span_ms, users, requests, errors, avg_ms, p95_ms, connect_ms, codes }.
import { unproject, ZONE_POINTS } from './worldmap.js'
import { zoneOf } from './zones.js'

export const STEP_S = 2
const WINDOW = 5 // samples per zone that make up "now" (10 s): single samples jump too much to read
const MIN_SPAN_MS = 500 // the last sample of a run can be a few ms short, its rate means nothing
const NEAR_MS = 40 // a connection this fast stays within the region
export const CODES = ['2xx', '3xx', '4xx', '5xx', 'none']

// Keeps every sample once, in order of time.
export function addSamples(old, incoming) {
  const key = (s) => `${s.zone} ${s.t}`
  const seen = new Set(old.map(key))
  const fresh = (incoming || []).filter((s) => !seen.has(key(s)) && seen.add(key(s)))
  return fresh.length ? [...old, ...fresh].sort((a, b) => a.t - b.t) : old
}

// The samples of several sources of a zone as samples of the zone. A moment some of them have not reported yet waits, at
// most LAG_S long: half of the users would look like a drop.
const LAG_S = 10
export function byZone(samples, sources, open = true) {
  if (sources.every((s) => zoneOf(s) === s)) return samples
  const last = {}
  for (const s of samples) last[s.zone] = Math.max(last[s.zone] ?? -1, s.t)
  const slots = new Map()
  for (const s of samples) {
    const zone = zoneOf(s.zone)
    const t = Math.round(s.t / STEP_S) * STEP_S
    const slot = slots.get(`${zone} ${t}`) || { zone, t, rows: [] }
    slot.rows.push(s)
    slots.set(`${zone} ${t}`, slot)
  }
  const add = (rows, k) => rows.reduce((n, s) => n + (s[k] || 0), 0)
  const out = []
  for (const { zone, t, rows } of slots.values()) {
    const own = sources.filter((s) => zoneOf(s) === zone)
    const newest = Math.max(...own.map((s) => last[s] ?? -1))
    const waiting = own.some((s) => !rows.some((r) => r.zone === s) && (last[s] ?? -1) < t)
    if (open && waiting && newest - t < LAG_S) continue
    const requests = add(rows, 'requests')
    const spans = own.map((s) =>
      add(
        rows.filter((r) => r.zone === s),
        'span_ms',
      ),
    )
    const connects = rows.map((r) => r.connect_ms).filter((v) => v != null)
    const codes = {}
    for (const r of rows) for (const [c, n] of Object.entries(r.codes || {})) codes[c] = (codes[c] || 0) + n
    out.push({
      zone,
      t,
      span_ms: Math.max(...spans),
      users: own.reduce((n, s) => n + (rows.filter((r) => r.zone === s).pop()?.users || 0), 0),
      requests,
      errors: add(rows, 'errors'),
      codes,
      connect_ms: connects.length ? Math.min(...connects) : null,
      avg_ms: requests ? Math.round(rows.reduce((n, r) => n + (r.avg_ms || 0) * r.requests, 0) / requests) : null,
    })
  }
  return out.sort((a, b) => a.t - b.t)
}

// Does the site refuse one of the addresses? 403 and 429 for a good part of the requests, too few of them prove nothing.
const BLOCKED_PCT = 20
const BLOCKED_LEAST = 20
export const looksBlocked = (codes, requests) => {
  const n = (codes && codes.blocked) || 0
  return n >= BLOCKED_LEAST && n * 100 >= requests * BLOCKED_PCT
}

// From which second to ask again: the slowest source decides, but one silent source must not reload the whole run.
export function nextAfter(samples, sources) {
  if (!samples.length) return -1
  const last = sources.map((z) => samples.reduce((m, s) => (s.zone === z ? Math.max(m, s.t) : m), -1))
  return Math.max(Math.min(...last), Math.max(...last) - 60)
}

export function summarize(list) {
  const out = { requests: 0, errors: 0, users: 0, rps: 0, avg_ms: null, error_pct: null, codes: {} }
  const perZone = {}
  let sum = 0
  for (const s of list) {
    out.requests += s.requests
    out.errors += s.errors
    sum += (s.avg_ms || 0) * s.requests
    for (const c of [...CODES, 'blocked']) if (s.codes && s.codes[c]) out.codes[c] = (out.codes[c] || 0) + s.codes[c]
    const z = perZone[s.zone] || (perZone[s.zone] = { ms: 0, requests: 0, users: 0 })
    z.ms += s.span_ms
    z.requests += s.requests
    z.users = s.users // samples come in order of time
  }
  for (const z of Object.values(perZone)) {
    out.users += z.users
    if (z.ms) out.rps += (z.requests * 1000) / z.ms
  }
  if (out.requests) {
    out.avg_ms = Math.round(sum / out.requests)
    out.error_pct = (100 * out.errors) / out.requests
  }
  return out
}

// Whole run and "now" (with the 10 s before, for the trend) for each zone and for all together.
export function overview(samples, zones) {
  const per = zones.map((zone) => {
    const own = samples.filter((s) => s.zone === zone)
    const connect = own.reduce((m, s) => (s.connect_ms == null ? m : m == null ? s.connect_ms : Math.min(m, s.connect_ms)), null)
    const maxUsers = own.reduce((m, s) => Math.max(m, s.users), 0) // the last sample of a finished test has only the slowest users left
    return { zone, own, maxUsers, connect_ms: connect, total: summarize(own), now: summarize(own.slice(-WINDOW)) }
  })
  const cut = (from, to) => summarize(per.flatMap((p) => p.own.slice(from, to)))
  const complete = per.every((p) => p.own.length >= 2 * WINDOW)
  return { zones: per, total: summarize(samples), now: cut(-WINDOW), before: complete ? cut(-2 * WINDOW, -WINDOW) : null }
}

// 'up' | 'down' | 'same'; changes under 5 % or smaller than `least` are noise.
export function trend(now, before, least = 0.05) {
  if (now == null || before == null) return ''
  const diff = now - before
  return Math.abs(diff) < Math.max(Math.abs(before) * 0.05, least) ? 'same' : diff > 0 ? 'up' : 'down'
}

// Lines per zone: { users: { nbg1: [[t, v], …] }, rps, avg, errors }. Times are rounded so that the zones line up.
export function series(samples, zones) {
  const out = { users: {}, rps: {}, avg: {}, errors: {} }
  for (const zone of zones) {
    for (const k of Object.keys(out)) out[k][zone] = []
    for (const s of samples) {
      if (s.zone !== zone || s.span_ms < MIN_SPAN_MS) continue
      const t = Math.round(s.t / STEP_S) * STEP_S
      out.users[zone].push([t, s.users])
      out.rps[zone].push([t, Math.round((s.requests * 10000) / s.span_ms) / 10])
      out.avg[zone].push([t, s.avg_ms])
      out.errors[zone].push([t, s.requests ? Math.round((s.errors * 1000) / s.requests) / 10 : null])
    }
  }
  return out
}

// Where the target answers from, judged by the time to connect: { kind: 'near', zone } one zone is close to it,
// 'spread' two are that are too far apart for one place to reach both this fast (a CDN answers in each region), 'unknown' none is, '' nothing measured yet.
export function targetPlace(zones) {
  const known = zones.filter((z) => z.connect_ms != null)
  if (!known.length) return { kind: '' }
  const near = known.filter((z) => z.connect_ms <= NEAR_MS).sort((a, b) => a.connect_ms - b.connect_ms)
  const place = (z) => unproject(...ZONE_POINTS[z.zone])
  const mapped = near.filter((z) => Object.hasOwn(ZONE_POINTS, z.zone))
  if (mapped.some((a) => mapped.some((b) => km(place(a), place(b)) > (a.connect_ms + b.connect_ms + 2) * KM_PER_MS))) return { kind: 'spread' }
  return near.length ? { kind: 'near', zone: near[0].zone } : { kind: 'unknown' }
}

const KM_PER_MS = 100 // light in fibre, there and back: no answer comes from further away than this
function km(a, b) {
  const rad = Math.PI / 180
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

// What the map shows: the user's own choice, then the place found from the address, then the estimate. A CDN answers
// near every zone, so its address says nothing: seen by several fast zones or by an answer faster than the way allows.
export function shownPlace(own, found, estimate, zones = []) {
  if (own) return { kind: 'set', ...own }
  const tooFast = (z) =>
    z.connect_ms != null && Object.hasOwn(ZONE_POINTS, z.zone) && km(found, unproject(...ZONE_POINTS[z.zone])) > (z.connect_ms + 1) * KM_PER_MS
  return found && estimate.kind !== 'spread' && !zones.some(tooFast) ? { kind: 'found', ...found } : estimate
}

export function clock(seconds) {
  const s = Math.max(0, Math.round(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
