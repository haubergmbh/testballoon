// Result model of the SEO & speed section. Pure: run + findings in, states and i18n keys out.
import { rate, worst } from './rating.js'
import { AUDITS } from './audits.js'

// Google's score bands.
export const SCORE_LIMIT = { good: 90, poor: 50 }
// Lighthouse 13 control points (p10 / median): stricter on desktop.
const METRIC_LIMITS = {
  mobile: { lcp_ms: [2500, 4000], tbt_ms: [200, 600], cls: [0.1, 0.25], fcp_ms: [1800, 3000], si_ms: [3387, 5800] },
  desktop: { lcp_ms: [1200, 2400], tbt_ms: [150, 350], cls: [0.1, 0.25], fcp_ms: [934, 1600], si_ms: [1311, 2300] },
}
export const PARTS = ['performance', 'seo', 'best-practices']
const METRICS = [
  ['lcp_ms', 'sec'],
  ['tbt_ms', 'ms'],
  ['fcp_ms', 'sec'],
  ['si_ms', 'sec'],
  ['cls', 'num'],
]
const ORDER = { down: 0, warn: 1, info: 2 }
const NOTICEABLE_MS = 500
// Audits that only repeat a metric shown above.
const METRIC_AUDITS = new Set(['interactive', 'max-potential-fid'])

export function auditId(finding) {
  const ref = String((finding && finding.reference) || '')
  const id = ref.startsWith('audit:') ? ref.slice(6) : ''
  return id === 'layout-shifts' ? 'cls-culprits-insight' : id // two audits for one cause
}

// "Title (save ~1200ms, ~220KB)", then one "At: ..." line per place.
export function parseDetail(detail) {
  const [first, ...rest] = String(detail || '').split('\n')
  const save = first.match(/\(save ([^)]*)\)\s*$/)
  const pick = (unit) => {
    const m = save && save[1].match(new RegExp('~(\\d+)' + unit))
    return m ? Number(m[1]) : 0
  }
  return { ms: pick('ms'), kb: pick('KB'), places: rest.filter((l) => l.startsWith('At: ')).map((l) => l.slice(4)) }
}

// fast: the page has a good speed score, so a general speed advice is only a note unless it saves noticeable time.
export function describeFinding(f, fast = false) {
  const ref = String(f.reference || '')
  const id = auditId(f)
  const audit = Object.hasOwn(AUDITS, id) ? AUDITS[id] : null
  const info = parseDetail(f.detail)
  let state = 'info'
  if (ref.startsWith('error:') || (audit && audit.blocks)) state = 'down'
  else if (ref.startsWith('score:') || ref.startsWith('metric:')) state = f.severity === 'high' ? 'down' : 'warn'
  else if ((audit && audit.warn && !(audit.speed && fast)) || info.ms >= NOTICEABLE_MS) state = 'warn'
  const kind = ref.startsWith('error:') ? 'error' : ref.startsWith('score:') || ref.startsWith('metric:') ? 'limit' : 'audit'
  return { ...info, finding: f, id: id || ref, kind, audit, state }
}

const isShown = (f) => f && !f.hidden && !METRIC_AUDITS.has(auditId(f))

// A page other than the start page is often kept out of search engines on purpose, such as an imprint.
const blockerState = (id, start) => (!start && id === 'is-crawlable' ? 'warn' : 'down')

// Every page of a run with its state: [{ url, start, scores, state, part, error }]. part: the weakest score, error: could not be measured.
export function pageStates(run, findings) {
  const kpis = (run && run.kpis) || {}
  const start = { url: run && run.target, start: true, scores: kpis.scores || {} }
  return [start, ...(kpis.pages || [])].map((p) => {
    const mine = (findings || []).filter((f) => isShown(f) && (f.url ? f.url === p.url : p.start)).map((f) => describeFinding(f))
    const scores = p.scores || {}
    const part = PARTS.filter((k) => scores[k] != null).sort((a, b) => scores[a] - scores[b])[0] || ''
    const error = p.error === true || mine.some((i) => i.kind === 'error')
    const states = [part && rate(scores[part], SCORE_LIMIT), ...mine.filter((i) => i.audit && i.audit.blocks).map((i) => blockerState(i.id, p.start))].filter(
      Boolean,
    )
    return { url: p.url, start: p.start === true, scores, part, error, state: error ? 'down' : part ? worst(states) : 'unknown' }
  })
}

const LIGHT_ORDER = ['down', 'warn', 'unknown', 'ok']
export const byNeed = (a, b) =>
  LIGHT_ORDER.indexOf(a.state) - LIGHT_ORDER.indexOf(b.state) || Number(b.error) - Number(a.error) || (a.scores[a.part] ?? 101) - (b.scores[b.part] ?? 101)

// The same cause on several pages is one item.
function groupItems(findings, target, speed) {
  const groups = new Map()
  for (const f of findings) {
    const url = f.url || target
    const item = describeFinding(f, speed.get(url) >= SCORE_LIMIT.good)
    const state = item.audit && item.audit.blocks ? blockerState(item.id, url === target) : item.state
    const g = groups.get(item.id)
    if (!g) {
      groups.set(item.id, { ...item, state, ids: [f.id], pages: [url], places: [...item.places] })
      continue
    }
    g.ids.push(f.id)
    if (!g.pages.includes(url)) g.pages.push(url)
    if (ORDER[state] < ORDER[g.state]) g.state = state
    g.ms = Math.max(g.ms, item.ms)
    g.kb = Math.max(g.kb, item.kb)
    g.places = [...new Set([...g.places, ...item.places])].slice(0, 3)
  }
  return [...groups.values()].sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.ms - a.ms || b.kb - a.kb || b.pages.length - a.pages.length)
}

// parts and metrics are those of the start page; the state covers every page.
export function seoResult(run, findings = []) {
  const kpis = (run && run.kpis) || {}
  const scores = kpis.scores || {}
  const device = kpis.form_factor === 'desktop' ? 'desktop' : 'mobile'
  const target = run && run.target
  const speed = new Map([[target, scores.performance], ...(kpis.pages || []).map((p) => [p.url, (p.scores || {}).performance])])
  const items = groupItems(findings.filter(isShown), target, speed)
  const atStart = items.filter((i) => i.pages.includes(target))
  const pageError = atStart.find((i) => i.kind === 'error')
  const parts = PARTS.filter((key) => scores[key] != null).map((key) => {
    const blocker = atStart.find((i) => i.audit && i.audit.blocks === key)
    return { key, value: scores[key], state: blocker ? 'down' : rate(scores[key], SCORE_LIMIT), blocker: blocker ? blocker.id : '' }
  })
  const metrics = METRICS.filter(([key]) => kpis.cwv && kpis.cwv[key] != null).map(([key, fmt]) => {
    const [good, poor] = METRIC_LIMITS[device][key]
    const limit = { good, poor }
    return { key, fmt, limit, value: kpis.cwv[key], state: rate(kpis.cwv[key], limit) }
  })
  const own = pageError ? 'down' : parts.length ? worst(parts.map((p) => p.state)) : 'unknown'
  const pages = pageStates(run, findings)
  const state =
    own === 'unknown'
      ? own
      : worst([
          own,
          ...pages
            .slice(1)
            .map((p) => p.state)
            .filter((s) => s !== 'unknown'),
        ])
  const vars = { n: pages.filter((p) => p.state === state).length, total: pages.length }
  return {
    state,
    headline: state === own ? headline(state, pageError, parts) : `seo.h.pages.${state}${vars.n === 1 ? '1' : ''}`,
    vars,
    parts,
    metrics,
    items,
    device,
    pages,
    pageError: Boolean(pageError),
  }
}

// The one sentence at the top: the reason, not a number.
function headline(state, pageError, parts) {
  if (pageError) return 'res.h.error'
  if (state === 'unknown') return 'res.h.unknown'
  if (state === 'ok') return parts.length === PARTS.length ? 'seo.h.ok' : 'seo.h.okPart'
  const reason = parts.find((p) => p.state === state && p.blocker) || parts.find((p) => p.state === state)
  return reason.blocker ? `seo.h.${reason.blocker}` : `seo.h.${reason.key}.${state}`
}
