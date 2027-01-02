// What the block "At a glance" of a comparison shows: two runs side by side, drawn from the same values as their result pages.
// Pure, tested in test/compareoverview.test.mjs. a = the baseline, b = the run judged against it.
import { findingTitle } from '../resultsections.js'
import { checkRows } from '../checks.js'
import { STEP_S, series, summarize } from '../loadlive.js'
import { SEVERITY_ORDER } from './severity.js'

const rank = (severity) => {
  const i = SEVERITY_ORDER.indexOf(severity)
  return i < 0 ? SEVERITY_ORDER.length : i
}

// Scheme, query and a slash at the end do not make another page.
const pageOf = (url) =>
  String(url)
    .replace(/^https?:\/\//i, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')

// One entry per cause, named like on the result page: the same finding on many pages is one thing to fix.
export function causesOf(section, findings, t) {
  const causes = new Map()
  for (const f of findings || []) {
    const title = findingTitle(section, f, t)
    const c = causes.get(title) || { title, severity: f.severity, urls: new Set() }
    if (rank(f.severity) < rank(c.severity)) c.severity = f.severity
    if (f.url) c.urls.add(pageOf(f.url))
    causes.set(title, c)
  }
  return [...causes.values()].map(({ urls, ...c }) => ({ ...c, pages: urls.size })).sort((x, y) => rank(x.severity) - rank(y.severity) || y.pages - x.pages)
}

// before: on how many pages a cause was in the baseline that is still open.
export function diffCauses(section, a, b, t) {
  const [old, now] = [causesOf(section, a, t), causesOf(section, b, t)]
  const before = new Map(old.map((c) => [c.title, c.pages]))
  const open = new Set(now.map((c) => c.title))
  return {
    added: now.filter((c) => !before.has(c.title)),
    recurring: now.filter((c) => before.has(c.title)).map((c) => ({ ...c, before: before.get(c.title) })),
    fixed: old.filter((c) => !open.has(c.title)),
  }
}

// The part values of both results as pairs of bars. width in percent of the larger value, or of the highest possible one.
export function overviewBars(a, b) {
  return a.parts
    .map((p) => [p, b.parts.find((q) => q.key === p.key)])
    .filter(([p, q]) => q && Number.isFinite(Number(p.raw)) && Number.isFinite(Number(q.raw)))
    .map(([p, q]) => {
      const max = p.max || Math.max(Number(p.raw), Number(q.raw)) || 1
      const bar = (x) => ({ value: x.value, state: x.state || '', width: Math.round((1000 * Number(x.raw)) / max) / 10 })
      return { key: p.key, label: p.label, a: bar(p), b: bar(q) }
    })
}

const BAD = ['failed', 'flaky']
const CHANGES = ['broken', 'fixed', 'failing', 'ok', 'other']

// Every test that both runs executed, by its name: [{ title, sub, a, b, change }], what changed first. a, b: light and label.
export function diffChecks(runA, runB, checksA, checksB, t) {
  const keyed = (run, checks) => {
    const seen = new Map()
    const rows = checkRows(run, checks || [], t)
    return new Map(
      rows.map((row, i) => {
        const id = JSON.stringify([checks[i].name, checks[i].role || '', checks[i].device || ''])
        seen.set(id, (seen.get(id) || 0) + 1)
        return [id + seen.get(id), row]
      }),
    )
  }
  const [old, now] = [keyed(runA, checksA), keyed(runB, checksB)]
  const change = (a, b) => {
    if (BAD.includes(a) && b === 'ok') return 'fixed'
    if (a === 'ok' && BAD.includes(b)) return 'broken'
    return BAD.includes(a) && BAD.includes(b) ? 'failing' : a === 'ok' && b === 'ok' ? 'ok' : 'other'
  }
  const side = ({ light, label }) => ({ light, label })
  return [...now]
    .filter(([id]) => old.has(id))
    .map(([id, b]) => ({ id, title: b.title, sub: b.sub, a: side(old.get(id)), b: side(b), change: change(old.get(id).state, b.state) }))
    .sort((x, y) => CHANGES.indexOf(x.change) - CHANGES.indexOf(y.change))
}

// Mean response time of all zones over the test: [[second, ms], …].
export function responseLine(samples) {
  const at = new Map()
  for (const s of samples || []) {
    const t = Math.round(s.t / STEP_S) * STEP_S
    at.set(t, [...(at.get(t) || []), s])
  }
  const zones = [...new Set((samples || []).map((s) => s.zone))]
  const usable = new Set(zones.flatMap((z) => series(samples, [z]).avg[z].map(([t]) => t))) // leaves out the cut off last step
  return [...at]
    .filter(([t]) => usable.has(t))
    .sort(([x], [y]) => x - y)
    .map(([t, list]) => [t, summarize(list).avg_ms])
}
