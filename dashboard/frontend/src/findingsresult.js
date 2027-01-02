// Result model of the sections that count findings: accessibility and security. Pure.
import { worst } from './rating.js'
import { A11Y_FINDINGS, SECURITY_FINDINGS } from './knownfindings.js'

const LEVEL = { critical: 'severe', high: 'severe', medium: 'medium' }
export const STATE = { severe: 'down', medium: 'warn', minor: 'info' }
const PARTS = ['severe', 'medium', 'minor']
const RANK = { critical: 0, high: 1, medium: 2, low: 3 }
const rank = (severity) => RANK[severity] ?? 4
const MAX_PAGES = 5
const MAX_PLACES = 3

export function findText(list, finding) {
  const values = [finding.name, finding.reference].map((v) => String(v || '').toLowerCase())
  const hit = (name) => values.some((v) => (name.endsWith('*') ? v.startsWith(name.slice(0, -1)) : v === name))
  return list.find((entry) => entry.names.some(hit)) || null
}

// axe details: "Description (3 element(s): a | b | c)".
function axePlaces(detail) {
  const m = String(detail || '').match(/\(\d+ element\(s\): (.*)\)$/s)
  return m ? m[1].split(' | ').filter(Boolean) : []
}

// The protective headers a finding names, as they are written in a server configuration.
const HEADER =
  /\b(?:referrer|permissions|content-security|cross-origin-(?:embedder|opener|resource))[- ]policy\b|\b(?:x-permitted-cross-domain-policies|strict-transport-security|x-frame-options|x-content-type-options)\b/gi
const headerNames = (f) =>
  (`${f.name} ${f.detail || ''}`.match(HEADER) || []).map((h) =>
    h
      .toLowerCase()
      .replace(/ /g, '-')
      .replace(/(^|-)[a-z]/g, (c) => c.toUpperCase()),
  )

// One item per cause: the same finding on many pages is one thing to fix.
export function groupFindings(findings, texts) {
  const groups = new Map()
  for (const f of findings) {
    const text = findText(texts, f)
    const ref = String(f.reference || '')
    const kind = ref.startsWith('error:') ? 'error' : ref === 'scan-incomplete' ? 'incomplete' : 'finding'
    const key = kind !== 'finding' ? kind : text ? 't:' + texts.indexOf(text) : 'n:' + f.name
    const g = groups.get(key) || {
      key,
      kind,
      text,
      severity: f.severity,
      name: f.name,
      detail: f.detail,
      ids: [],
      pages: new Set(),
      places: new Set(),
      tech: new Set(),
    }
    if (rank(f.severity) < rank(g.severity)) g.severity = f.severity
    g.ids.push(f.id)
    if (f.url) g.pages.add(f.url)
    if (f.tool === 'axe') for (const p of axePlaces(f.detail)) g.places.add(p)
    if (text && text.namesHeaders) for (const h of headerNames(f)) g.places.add(h)
    g.tech.add([f.tool, f.name, ref].filter(Boolean).join(' · '))
    groups.set(key, g)
  }
  return [...groups.values()]
    .sort((a, b) => rank(a.severity) - rank(b.severity) || b.pages.size - a.pages.size)
    .map((g) => {
      const level = g.kind === 'error' ? 'severe' : LEVEL[g.severity] || 'minor'
      const pages = [...g.pages]
      return {
        ...g,
        level,
        state: STATE[level],
        pages: pages.slice(0, MAX_PAGES),
        morePages: Math.max(0, pages.length - MAX_PAGES),
        places: g.text && g.text.namesHeaders ? [...g.places].sort() : [...g.places].slice(0, MAX_PLACES),
        tech: [...g.tech],
      }
    })
}

// Risk index 0..100. The light decides the third it lies in (0-33 good, 34-66 could be better, 67-100 act now), the
// number and weight of the causes the place within it, so the index can never contradict the light.
export const RISK_LIMIT = { good: 33, poor: 66 }
const RISK_START = { ok: 0, warn: 34, down: 67 }
const RISK_WEIGHT = { critical: 15, high: 6, medium: 3, low: 1 }

function riskIndex(state, items) {
  const own = items.reduce((sum, i) => sum + (RISK_WEIGHT[i.severity] || 0), 0)
  const first = { ok: 0, warn: RISK_WEIGHT.medium, down: RISK_WEIGHT.high }[state]
  return RISK_START[state] + Math.max(0, Math.min(state === 'warn' ? 32 : 33, own - first))
}

export function findingsResult(run, findings, texts, prefix) {
  const counts = run && run.kpis && run.kpis.severity_counts
  const items = groupFindings(
    (findings || []).filter((f) => f && !f.hidden),
    texts,
  )
  const has = (kind) => items.some((i) => i.kind === kind)
  // A run that ended without a result has neither counts nor a passed check; it must not look clean.
  const usable = Boolean(counts) && Array.isArray(findings) && (run.passed > 0 || run.failed > 0)
  if (has('error')) return { state: 'down', headline: 'res.h.error', parts: [], items }
  if (!usable) return { state: 'unknown', headline: 'res.h.unknown', parts: [], items }
  const parts = PARTS.map((key) => {
    const value = items.filter((i) => i.level === key && i.kind === 'finding').length
    return { key, value, state: key === 'minor' ? '' : value ? STATE[key] : 'ok' }
  })
  const state = worst([...parts.map((p) => p.state).filter(Boolean), ...(has('incomplete') ? ['unknown'] : [])])
  const causes = items.filter((i) => i.kind === 'finding')
  const bySeverity = Object.fromEntries(['critical', 'high', 'medium', 'low', 'info'].map((s) => [s, causes.filter((i) => i.severity === s).length]))
  return {
    state,
    headline: state === 'unknown' ? `${prefix}.h.incomplete` : `${prefix}.h.${state}`,
    parts,
    items,
    ...(state === 'unknown' ? {} : { risk: riskIndex(state, causes), causes: bySeverity }),
  }
}

export const a11yResult = (run, findings) => findingsResult(run, findings, A11Y_FINDINGS, 'a11y')
export const securityResult = (run, findings) => findingsResult(run, findings, SECURITY_FINDINGS, 'sec')
