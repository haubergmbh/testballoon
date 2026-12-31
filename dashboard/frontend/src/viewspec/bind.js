// Pure binding + formatting helpers for the ViewSpec widgets and the comparison. No React/DOM —
// unit-tested in test/viewspec.test.mjs. getPath reads a dotted path off a run; formatStat renders a KPI value
// ('—' for missing = honest "not available"); the *Segments build donut inputs with the fixed palette.
import { SEVERITY_ORDER, SEVERITY_COLOR } from './severity.js'

export function getPath(obj, path) {
  if (!obj || !path) return undefined
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)
}

export function sumValues(obj) {
  if (!obj || typeof obj !== 'object') return 0
  return Object.values(obj).reduce((a, v) => a + (Number(v) || 0), 0)
}

// Format a resolved value for a tile. 'sum' totals an object's values; other fmts assume a scalar.
export function formatStat(value, fmt, t, locale = 'en') {
  const number = (digits) => Number(value).toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  if (fmt === 'sum') return String(sumValues(value))
  if (value == null || value === '') return '—'
  switch (fmt) {
    case 'pct':
      return Math.round(Number(value) * 100) + '%'
    case 'int':
      return number(0)
    case 'num':
      return String(Number(value))
    case 'rate':
      return number(1) + '/s'
    case 'percent':
      return number(1) + ' %' // already 0..100
    case 'ms':
      return number(0) + ' ms'
    case 'status':
      return t ? t('st.' + value) : String(value)
    default:
      return String(value)
  }
}

// Donut segments from a severity_counts object (fixed order + palette); zero buckets dropped.
export function severitySegments(counts, labelOf) {
  if (!counts) return []
  return SEVERITY_ORDER.map((k) => ({ name: labelOf ? labelOf(k) : k, value: Number(counts[k]) || 0, color: SEVERITY_COLOR[k] })).filter((s) => s.value > 0)
}

// Top-N rank items from findings, grouped by a field (url/name/reference). Pure.
export function rankFindings(findings, groupBy, top) {
  const counts = new Map()
  for (const f of findings || []) {
    const key = (f && f[groupBy]) || ''
    if (!key) continue
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, top || 8)
}

// Stable identity of a finding across runs: tool + name + normalised url +
// reference (which already carries the cwe/wcag/template id). Client-side, from the fields the dashboard already has. Pure. A URL is normalised by dropping the scheme + any query/fragment + a trailing slash so cosmetic
// URL changes don't look like a new finding.
export function findingFingerprint(f) {
  if (!f) return ''
  const url = String(f.url || '')
    .replace(/^https?:\/\//i, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')
  return [String(f.tool || ''), String(f.name || ''), url, String(f.reference || '')].join('|')
}

// Cross-run finding diff: classify each finding vs a BASELINE run. `recurring` = present in both,
// `fixed` = in the baseline but gone, `added` ("new") = appeared since the baseline. One representative finding
// object per fingerprint is kept (the newer side for recurring/added, the baseline side for fixed). Pure.
export function diffFindings(baseline, other) {
  const baseMap = new Map()
  for (const f of baseline || []) baseMap.set(findingFingerprint(f), f)
  const otherMap = new Map()
  for (const f of other || []) otherMap.set(findingFingerprint(f), f)
  const added = []
  const recurring = []
  const fixed = []
  for (const [fp, f] of otherMap) (baseMap.has(fp) ? recurring : added).push(f)
  for (const [fp, f] of baseMap) if (!otherMap.has(fp)) fixed.push(f)
  return { added, recurring, fixed }
}

// Findings hotspot : a top-N
// group (url/reference) × severity matrix for one run's findings. Returns severity KEYS (canonical order, only
// those present), the top-N group LABELS (by total count, desc), and echarts cells [[sevIdx, groupIdx, count]].
// Pure — the widget localises the severity keys. Count is the cell value (colour ramp); severity is the x-axis.
export function findingsHeatmap(findings, groupBy, top) {
  const byGroup = new Map() // label -> { sev: count }
  for (const f of findings || []) {
    const label = (f && f[groupBy]) || ''
    if (!label) continue
    const sev = SEVERITY_ORDER.includes(f && f.severity) ? f.severity : 'info'
    const row = byGroup.get(label) || {}
    row[sev] = (row[sev] || 0) + 1
    byGroup.set(label, row)
  }
  const groups = [...byGroup.entries()]
    .map(([label, row]) => ({ label, row, total: Object.values(row).reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total)
    .slice(0, top || 8)
  const present = new Set()
  for (const g of groups) for (const s of Object.keys(g.row)) present.add(s)
  const severities = SEVERITY_ORDER.filter((s) => present.has(s))
  const cells = []
  groups.forEach((g, gi) => {
    severities.forEach((s, si) => {
      const v = g.row[s] || 0
      if (v > 0) cells.push([si, gi, v])
    })
  })
  return { severities, groups: groups.map((g) => g.label), cells }
}
