// Values of a load test: bounds of the start dialog (same as the settings, the server checks them again) and why a run
// passed or failed. No React, unit-tested in test/loadtest.test.mjs.
import { targetHost } from './errors.js'
import { clock } from './loadlive.js'
import { cloudOf } from './zones.js'

export const USERS_PER_SOURCE = 500
export const LOAD_BOUNDS = { threads: [3, 4500], rampup: [0, 7200], duration: [60, 7200] }

// The small load test of the own runner: same limits as PREVIEW_BOUNDS in db/loadlib.py.
export const PREVIEW_BOUNDS = { threads: [3, 100], duration: [60, 600] }
export const PREVIEW_DEFAULTS = { threads: 5, rampup: 10, duration: 60 }

export function outOfBounds(form, bounds) {
  return Object.entries(bounds)
    .filter(([k, [min, max]]) => form[k] === '' || !Number.isInteger(Number(form[k])) || Number(form[k]) < min || Number(form[k]) > max)
    .map(([k]) => k)
}

// Sources per chosen zone: each is a server with its own address, one unless the user wants more.
export const sourcesIn = (form, zone) => Number((form.sources || {})[zone] ?? 1)
export const sourceCount = (form) => form.zones.reduce((n, z) => n + sourcesIn(form, z), 0)

// Most sources in one zone: as many as servers exist or can be started there. An older engine names one number for all zones.
export const mostSources = (choice, zone) => ((choice.zones || []).find((z) => z.zone === zone) || {}).max_sources || choice.max_sources_zone || 1

// Sources of the test in one cloud, and how many more it takes: each cloud has a limit of its own, all together too.
export const cloudSources = (form, cloud) => form.zones.filter((z) => cloudOf(z) === cloud).reduce((n, z) => n + sourcesIn(form, z), 0)
export const roomIn = (form, choice, zone) =>
  Math.min((choice.max_sources ?? Infinity) - sourceCount(form), (choice.providers?.[cloudOf(zone)] ?? Infinity) - cloudSources(form, cloudOf(zone)))

// shown: the number as the language writes it.
export const usersText = (t, users, shown = users) => t(Number(users) === 1 ? 'live.usersN1' : 'live.usersN', { n: shown })

export const sourcesNeeded = (users) => Math.ceil(Number(users) / USERS_PER_SOURCE)

// Sources a load test can have at most with the zones on offer.
export function mostAtOnce(choice) {
  const each = (choice.zones || [])
    .map((z) => mostSources(choice, z.zone))
    .sort((a, b) => b - a)
    .slice(0, choice.max_zones || 3)
  return Math.max(
    1,
    Math.min(
      each.reduce((n, m) => n + m, 0),
      choice.max_sources || Infinity,
    ),
  )
}

// The engine says how many users it takes; one from before the clouds takes 500 from all sources together.
// The account may have a lower limit for users and minutes, it is part of max_users and max_minutes.
export function loadBounds(choice = {}) {
  const longest = (choice.max_minutes || Infinity) * 60
  return {
    threads: [LOAD_BOUNDS.threads[0], Math.min(LOAD_BOUNDS.threads[1], choice.max_users || USERS_PER_SOURCE, mostAtOnce(choice) * USERS_PER_SOURCE)],
    rampup: [0, Math.min(LOAD_BOUNDS.rampup[1], longest)],
    duration: [LOAD_BOUNDS.duration[0], Math.min(LOAD_BOUNDS.duration[1], longest)],
  }
}

// Same limits as db/loadlib.py: every source needs at least one user. choice: what the engine offers (api.loadZones).
export function loadErrors(form, choice = {}, planKind = '') {
  const bad = outOfBounds(form, loadBounds(choice))
  if (!form.zones.length) return [...bad, 'zones']
  if (form.zones.length > (choice.max_zones || 3)) return [...bad, 'manyZones']
  const n = sourceCount(form)
  if (
    form.zones.some((z) => !Number.isInteger(sourcesIn(form, z)) || sourcesIn(form, z) < 1 || sourcesIn(form, z) > mostSources(choice, z)) ||
    (choice.max_sources && n > choice.max_sources)
  )
    return [...bad, 'sources']
  if (Object.entries(choice.providers || {}).some(([cloud, most]) => cloudSources(form, cloud) > most)) return [...bad, 'cloud']
  if (bad.includes('threads')) return bad
  if (Number(form.threads) < n) return [...bad, 'fewUsers']
  if (Number(form.threads) > n * USERS_PER_SOURCE) return [...bad, 'manyUsers']
  if (form.free && isSmall(form, choice.free, planKind)) return bad // has limits of its own
  return !bad.includes('duration') && Number(form.duration) < leastMinutes(form, choice.rates) * 60 ? [...bad, 'short'] : bad
}

// Where the engine offers it, a small test from one source costs no minutes; an uploaded plan sets its users itself.
export function isSmall(form, free, planKind = '') {
  return !!free && planKind !== 'jmx' && sourceCount(form) === 1 && Number(form.threads) <= free.users && Number(form.duration) <= free.minutes * 60
}

// Which mistakes belong to the step "locations"; the others are in the values of the test.
export const atPlaces = (errors) => errors.filter((e) => ['zones', 'manyZones', 'sources', 'cloud', 'fewUsers', 'manyUsers'].includes(e))
export const atValues = (errors) => errors.filter((e) => !atPlaces(errors).includes(e))

// What a load test that has not begun yet waits for: [{ zone, state, need, ready }], state: ready, start, busy, away or
// unknown. An older engine only names the zones without a free server (waiting_for).
export function waitingPlaces(live, started) {
  const said = live.waiting_places || []
  const lacks = live.waiting_for || []
  return live.params.zones.map((zone) => {
    const need = (live.params.sources || {})[zone] || 1
    if (started) return { zone, state: 'ready', need, ready: need }
    return said.find((p) => p.zone === zone) || { zone, need, ready: 0, state: lacks.includes(zone) ? 'busy' : lacks.length ? 'ready' : 'unknown' }
  })
}

// The state of each source of a location: as far as the engine knows it, else the one of the location.
export const sourceStates = ({ need, ready, state, sources }) => Array.from({ length: need }, (_, i) => (sources || [])[i] || (i < ready ? 'ready' : state))

// Can a zone take the load test: at once, or after a server was started for it?
export const zoneUsable = (z) => !!(z.ready || z.on_demand)

// Minutes it usually takes before the sources start, named the same for every zone. Rarely it is up to 10.
export const LEAD_TIME = 2

// Minutes of the test alone and until its end.
export function runTimes(form) {
  const test = Math.ceil(Number(form.duration) / 60)
  return { test, total: LEAD_TIME + test }
}

// Preselected: Nuremberg with one source; without it one zone, if possible one that starts at once.
export function startZones(zones) {
  const first = zones.find((z) => z.zone === 'nbg1' && zoneUsable(z)) || zones.find((z) => z.ready) || zones.find(zoneUsable)
  return first ? [first.zone] : []
}

// Values of an earlier run for the start dialog; what the engine does not offer now is left out. No zones: params of the own runner.
export function againForm(params, zones) {
  const old = { ...params, ...(params.asked || {}) } // a run that went on with fewer sources is started as it was meant
  const there = (old.zones || []).filter((z) => (zones || []).some((x) => x.zone === z && zoneUsable(x)))
  const chosen = there.length ? there : startZones(zones || [])
  return {
    threads: Math.max(LOAD_BOUNDS.threads[0], old.threads), // earlier runs could be smaller
    rampup: old.rampup,
    duration: Math.max(LOAD_BOUNDS.duration[0], old.duration),
    plan: old.plan || '',
    path: old.path || '/',
    zones: chosen,
    sources: Object.fromEntries(Object.entries(old.sources || {}).filter(([z]) => chosen.includes(z))),
  }
}

// What did not start while the engine asks whether to go on: [{ zone, missing, need }].
export function missingSources(params, offer) {
  return params.zones
    .map((zone) => {
      const need = (params.sources || {})[zone] || 1
      return { zone, need, missing: need - (offer.sources[zone] || 0) }
    })
    .filter((z) => z.missing > 0)
}

// What a load test was charged, '' when it is not known.
export const chargedText = (t, minutes) =>
  minutes == null ? '' : minutes === 0 ? t('load.free') : t(minutes === 1 ? 'load.minutes1' : 'load.minutesN', { n: minutes })
export const usedText = (t, minutes) =>
  minutes == null ? '' : minutes === 0 ? t('load.usedNone') : t(minutes === 1 ? 'load.used1' : 'load.usedN', { n: minutes })

// The part of an address a load test requests: path and query, '/' when it is none.
export function pathOf(address) {
  try {
    const u = new URL(address)
    return u.pathname + u.search
  } catch {
    return '/'
  }
}

// Users of the source with the most.
export const usersEach = (form) => Math.ceil(Number(form.threads) / sourceCount(form))

// rates: [{ users, minutes, least }], the smallest step first, as TestBalloon says it: what a minute of the test uses, and how
// many minutes it takes at least, by the users of the source with the most. Without them every minute counts once.
const stepOf = (form, rates) => (rates || []).find((r) => usersEach(form) <= r.users) || (rates || []).at(-1) || {}
export const rateOf = (form, rates) => stepOf(form, rates).minutes || 1
export const leastMinutes = (form, rates) => stepOf(form, rates).least || 1

const STEP_MIN = 5 // the durations on offer, and the blocks in which a stopped test is charged

// What stopping costs: to the end of the block that runs, at least the minimum duration. Without a rule the time that ran.
export function stopNote(form, rates) {
  const minutes = leastMinutes(form, rates)
  const size = minutes > STEP_MIN ? '' : minutes > 1 ? 'Block' : '1'
  return { key: 'trig.loadStop' + (sourceCount(form) > 1 ? 'Each' : '') + size, minutes, block: STEP_MIN }
}

const SHORT_MIN = [1, 2, 3, 4] // only for the small tests without minutes

// The durations on offer in minutes. Our engine takes them in steps, as long as the users need at least. A small test
// without minutes may be shorter.
export function durations(form, choice = {}, planKind = '') {
  const most = loadBounds(choice).duration[1] / 60
  const least = leastMinutes(form, choice.rates)
  const short = form.free && isSmall({ ...form, duration: 60 }, choice.free, planKind) ? SHORT_MIN : []
  const steps = Array.from({ length: Math.floor(most / STEP_MIN) }, (_, i) => (i + 1) * STEP_MIN).filter((m) => m >= least)
  return [...short, ...steps]
}

// form with the next duration on offer instead of the one that is saved or was chosen for fewer users; own keeps that one.
export function fitDuration(form, choice, planKind) {
  const own = Number(form.duration)
  const offered = durations(form, choice, planKind)
  const minutes = offered.find((m) => m * 60 >= own) || offered.at(-1)
  return { ...form, own, duration: minutes ? minutes * 60 : own }
}

// The minimum duration in one sentence, null while the account says none.
export function leastNote(rates) {
  const last = (rates || []).at(-1)
  if (!last || !(last.least > 1)) return null
  const before = rates.at(-2)
  return before && before.least < last.least
    ? { key: 'trig.loadLeastFrom', least: rates[0].least, from: before.users + 1, most: last.least }
    : { key: 'trig.loadLeast', least: last.least }
}

// Load test minutes a run costs at most: its test time from every source. Start and upload are free.
export function loadMinutes(form, rates) {
  return Math.ceil(Number(form.duration) / 60) * sourceCount(form) * rateOf(form, rates)
}

// What the whole test would have cost when the engine offers a smaller one: the ticket keeps its rate, so the offer tells it.
export function minutesAgreed(params, offer) {
  const plain = loadMinutes({ duration: params.duration, zones: Object.keys(offer.sources), sources: offer.sources })
  return Math.round((loadMinutes(params) * offer.minutes) / plain)
}

// What to say about the minutes: the cost, with the balance if it is known, or how many are missing.
export function minutesNote(form, balance, rates) {
  const n = loadMinutes(form, rates)
  if (balance == null) return { n }
  return n > balance ? { key: 'trig.loadMissing', n, left: balance, missing: n - balance } : { key: 'trig.loadLeft', n, left: balance }
}

// "90 seconds", "5 minutes", "2:30 minutes"
export function timeText(t, seconds) {
  const s = Number(seconds)
  if (s < 120) return t('trig.sumSeconds', { n: s })
  return t('trig.sumMinutes', { n: s % 60 ? clock(s) : s / 60 })
}

export function loadPayload(form) {
  const several = form.zones.filter((z) => sourcesIn(form, z) > 1).map((z) => [z, sourcesIn(form, z)])
  return {
    threads: Number(form.threads),
    rampup: Number(form.rampup),
    duration: Number(form.duration),
    zones: form.zones,
    ...(several.length ? { sources: Object.fromEntries(several) } : {}),
    ...(form.plan ? { plan: form.plan } : { path: form.path || '/' }),
  }
}

// A recording only runs against its own site: requests to other hosts are left out, so nothing would be sent.
export function fitsTarget(recording, target) {
  const host = targetHost(target)
  return !host || targetHost(recording.target) === host
}

// Null when the run does not say which limit it was judged by, or when another reason decided.
export function loadVerdict(run) {
  const kpis = (run && run.kpis) || {}
  const limit = kpis.max_error_pct
  if (limit == null || kpis.samples == null) return null
  const ended = Number(kpis.stopped_s)
  if (ended > 0)
    return {
      key: kpis.stopped_by_user ? 'load.stoppedUser' : 'load.stoppedErrors',
      limit,
      time: Math.floor(ended / 60) + ':' + String(ended % 60).padStart(2, '0'),
    }
  if (Number(kpis.samples) === 0) return { key: 'load.noAnswer', limit }
  const over = Number(kpis.error_pct) > Number(limit)
  if (over !== (run.status === 'failed')) return null
  return { key: over ? 'load.limitBad' : 'load.limitOk', limit }
}
