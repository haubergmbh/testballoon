// Unit guard for the ViewSpec engine's declarative contract. The Playwright smoke proves the
// widgets actually render; this cheap test proves products.json never references a widget the registry can't
// resolve, and that the shared capability sets stay well-formed — the two data artifacts the engine reads.
//
// KNOWN_WIDGETS mirrors the keys of ./src/viewspec/registry.jsx (JSX, so not importable under node --test).
// Keep the two in sync: adding a widget type means adding it here AND to the registry.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { FINDING_SUITES, VISUAL_SUITES, MAX_COMPARE } from '../src/viewspec/capabilities.js'
import { getPath, sumValues, formatStat, severitySegments, rankFindings, findingFingerprint, diffFindings, findingsHeatmap } from '../src/viewspec/bind.js'
import { trendOption, zoneLinesOption, donutOption, barRankOption, gaugeOption, heatmapOption } from '../src/viewspec/charts.js'
import { SEVERITY_ORDER, SEVERITY_COLOR } from '../src/viewspec/severity.js'

const KNOWN_WIDGETS = new Set(['hidden_findings', 'note', 'headline', 'trend', 'breakdown', 'runs', 'run_detail', 'result', 'info'])

const products = JSON.parse(readFileSync(fileURLToPath(new URL('../src/viewspec/products.json', import.meta.url)), 'utf8'))

const suites = Object.keys(products).filter((k) => !k.startsWith('_'))

test('products.json: every suite has a start button and a non-empty widget list', () => {
  assert.ok(suites.length > 0, 'at least one product suite')
  for (const s of suites) {
    assert.ok(Array.isArray(products[s].run) && products[s].run.length > 0, `${s} is a non-empty array`)
  }
})

test('products.json: a _default fallback spec exists for unknown/restored views', () => {
  assert.ok(Array.isArray(products._default.run) && products._default.run.length > 0)
})

test('products.json: every widget entry resolves to a known registry type', () => {
  const specs = [...suites, '_default']
  for (const s of specs) {
    for (const entry of products[s].run) {
      const type = typeof entry === 'string' ? entry : entry.type
      assert.ok(KNOWN_WIDGETS.has(type), `unknown widget "${type}" in spec "${s}"`)
    }
  }
})

test('products.json: every section starts its own kind, the list of runs is no part of a result', () => {
  assert.deepEqual(Object.fromEntries(suites.map((s) => [s, products[s].kind])), {
    smoke: 'qa',
    load: 'performance',
    security: 'security',
    accessibility: 'accessibility',
    lighthouse: 'lighthouse',
  })
  for (const s of suites) assert.ok(!products[s].run.some((e) => (e.type || e) === 'runs'), s)
})

test('capabilities: finding/visual sets + compare cap are well-formed', () => {
  assert.ok(FINDING_SUITES.has('security') && FINDING_SUITES.has('accessibility') && FINDING_SUITES.has('smoke'))
  // Every visual suite is also a finding suite (screenshots accompany scannable runs) — guards a typo drift.
  for (const s of VISUAL_SUITES) assert.ok(FINDING_SUITES.has(s), `visual suite ${s} is also a finding suite`)
  assert.equal(MAX_COMPARE, 5)
  // lighthouse is a finding suite (budget violations + failing audits), not a visual one (HTML report, no screenshots).
  assert.ok(VISUAL_SUITES.has('scope'), 'the companion test shows its screenshots')
  assert.ok(VISUAL_SUITES.has('custom'), 'a saved test shows its screenshots')
  assert.ok(FINDING_SUITES.has('lighthouse'))
  assert.ok(!VISUAL_SUITES.has('lighthouse'))
})

test('products.json: SEO & speed explains the result first', () => {
  const types = products.lighthouse.run.map((e) => (typeof e === 'string' ? e : e.type))
  assert.equal(types[0], 'result')
  assert.ok(!types.includes('headline') && !types.includes('breakdown'), 'values are shown once, inside the result')
})

test('products.json: headline stats + breakdown bindings are well-formed', () => {
  const RANK_FIELDS = new Set(['url', 'name', 'reference'])
  for (const s of suites) {
    for (const entry of products[s].run) {
      if (typeof entry === 'string') continue
      if (entry.type === 'headline') {
        assert.ok(Array.isArray(entry.stats) && entry.stats.length, `${s} headline has stats`)
        for (const st of entry.stats) {
          assert.ok(st.bind && st.labelKey && st.fmt, `${s} headline stat is fully specified`)
        }
      }
      if (entry.type === 'breakdown') {
        if (entry.donut) assert.ok(['severity', 'status'].includes(entry.donut.source), `${s} donut source`)
        if (entry.rank) assert.ok(RANK_FIELDS.has(entry.rank.groupBy), `${s} rank groupBy is a finding field`)
      }
    }
  }
})

test('products.json: every section leads with its result; security keeps the OWASP×severity heatmap', () => {
  for (const s of suites) assert.equal(products[s].run[0].type, 'result', s)
  const bd = products.security.run.find((e) => typeof e === 'object' && e.type === 'breakdown')
  assert.ok(bd.heatmap && bd.heatmap.groupBy === 'owasp' && bd.heatmap.titleKey, 'security hotspot groups by OWASP')
  assert.ok(!bd.risk && !bd.donut, 'risk index and ring belong to the result page')
})

// --- pure binding helpers (bind.js) ---
const RUN = {
  status: 'failed',
  passed: 7,
  failed: 2,
  skipped: 1,
  kpis: { pass_rate: 0.78, flaky: 1, severity_counts: { critical: 1, high: 0, medium: 2, low: 3, info: 0 } },
}

test('bind: findingsHeatmap groups by OWASP for the security hotspot', () => {
  const findings = [
    { owasp: 'A01', severity: 'high' },
    { owasp: 'A01', severity: 'critical' },
    { owasp: 'A03', severity: 'medium' },
    { owasp: '', severity: 'low' },
  ]
  const hm = findingsHeatmap(findings, 'owasp', 10)
  assert.deepEqual(hm.groups, ['A01', 'A03']) // '' dropped, A01 first (2 > 1)
  assert.ok(hm.cells.length >= 3)
})

test('bind: getPath + sumValues read nested KPIs', () => {
  assert.equal(getPath(RUN, 'kpis.severity_counts.critical'), 1)
  assert.equal(getPath(RUN, 'kpis.missing.x'), undefined)
  assert.equal(sumValues(RUN.kpis.severity_counts), 6)
  assert.equal(sumValues(null), 0)
})

test('bind: formatStat renders each fmt + "—" for missing', () => {
  assert.equal(formatStat(0.78, 'pct'), '78%')
  assert.equal(formatStat(RUN.kpis.severity_counts, 'sum'), '6')
  assert.equal(formatStat(3, 'int'), '3')
  assert.equal(formatStat(1234, 'ms'), '1,234 ms')
  assert.equal(formatStat(18.34, 'rate', null, 'de-DE'), '18,3/s')
  assert.equal(formatStat(null, 'int'), '—')
  assert.equal(
    formatStat('failed', 'status', (k) => k),
    'st.failed',
  )
})

test('bind: severitySegments follow the fixed order + palette, drop zeros', () => {
  const segs = severitySegments(RUN.kpis.severity_counts)
  assert.deepEqual(
    segs.map((s) => s.name),
    ['critical', 'medium', 'low'],
  ) // high/info are 0 → dropped
  assert.equal(segs[0].color, SEVERITY_COLOR.critical)
  assert.equal(SEVERITY_ORDER[0], 'critical')
})

test('bind: rankFindings aggregates correctly', () => {
  const rank = rankFindings([{ url: '/a' }, { url: '/a' }, { url: '/b' }, { url: '' }], 'url', 8)
  assert.deepEqual(rank, [
    { label: '/a', value: 2 },
    { label: '/b', value: 1 },
  ]) // empty key skipped, sorted desc
})

test('bind: findingFingerprint normalises the url; diffFindings → New/Fixed/Recurring', () => {
  // Cosmetic URL differences (scheme / query / trailing slash) are the SAME finding.
  assert.equal(
    findingFingerprint({ tool: 'zap', name: 'XSS', url: 'https://x/a/?q=1', reference: 'cwe-79' }),
    findingFingerprint({ tool: 'zap', name: 'XSS', url: 'http://x/a', reference: 'cwe-79' }),
  )
  const baseline = [
    { tool: 'zap', name: 'XSS', url: 'https://x/a', reference: 'cwe-79', severity: 'high' },
    { tool: 'zap', name: 'Header', url: 'https://x/', reference: '', severity: 'low' },
  ]
  const other = [
    { tool: 'zap', name: 'XSS', url: 'https://x/a?v=2', reference: 'cwe-79', severity: 'high' }, // recurring
    { tool: 'nuclei', name: 'CVE-2026', url: 'https://x/b', reference: 'cve', severity: 'critical' }, // new
  ]
  const { added, fixed, recurring } = diffFindings(baseline, other)
  assert.deepEqual(
    added.map((f) => f.name),
    ['CVE-2026'],
  )
  assert.deepEqual(
    fixed.map((f) => f.name),
    ['Header'],
  )
  assert.deepEqual(
    recurring.map((f) => f.name),
    ['XSS'],
  )
})

test('bind: findingsHeatmap builds a top-N group × severity matrix (canonical sev order, count cells)', () => {
  const findings = [
    { url: '/a', severity: 'high' },
    { url: '/a', severity: 'high' },
    { url: '/a', severity: 'low' },
    { url: '/b', severity: 'critical' },
    { url: '', severity: 'high' }, // empty group → skipped
  ]
  const hm = findingsHeatmap(findings, 'url', 8)
  assert.deepEqual(hm.groups, ['/a', '/b']) // /a (3) before /b (1), empty dropped
  assert.deepEqual(hm.severities, ['critical', 'high', 'low']) // canonical order, only present
  // cells [sevIdx, groupIdx, count]: /a has 2 high (sevIdx 1, groupIdx 0) + 1 low (sevIdx 2, groupIdx 0); /b 1 critical.
  assert.ok(hm.cells.some((c) => c[0] === 1 && c[1] === 0 && c[2] === 2))
  assert.ok(hm.cells.some((c) => c[0] === 2 && c[1] === 0 && c[2] === 1))
  assert.ok(hm.cells.some((c) => c[0] === 0 && c[1] === 1 && c[2] === 1))
})

// --- pure chart option builders (charts.js) ---
test('charts: builders return an option with data, null when empty', () => {
  assert.equal(donutOption([]), null)
  assert.ok(donutOption([{ name: 'x', value: 1, color: '#000' }]).series[0].type === 'pie')
  assert.equal(barRankOption([]), null)
  assert.ok(barRankOption([{ label: 'a', value: 2 }]).series[0].type === 'bar')
  assert.equal(gaugeOption(null), null)
  assert.equal(gaugeOption(42).series[0].data[0].value, 42)
  assert.equal(heatmapOption('x', 'y', []), null)
  assert.ok(heatmapOption(['a'], ['b'], [[0, 0, 5]]).series[0].type === 'heatmap')
})

test('charts: the zones of the light lie behind a trend and end at the axis', () => {
  const p = (value, state) => ({ label: 'x', title: 'x', value, state })
  assert.equal(trendOption([p(3)]), null)
  assert.equal(trendOption([p(3), p(null)]), null)
  const zones = (o) => o.series[0].markArea.data.map(([a, b]) => [a.yAxis, b.yAxis])
  assert.deepEqual(zones(trendOption([p(40), p(80)], { limit: { good: 90, poor: 50 }, max: 100 })), [
    [0, 50],
    [50, 90],
    [90, 100],
  ])
  assert.deepEqual(zones(trendOption([p(40), p(80)], { limit: { good: 1000, poor: 3000 } })), [[0, 100]])
  assert.equal(trendOption([p(40), p(100)]).yAxis.max, 200)
  assert.equal(trendOption([p(40), p(100)], { ceiling: 100 }).yAxis.max, 100) // a share
  assert.equal(trendOption([p(0), p(3)], { ceiling: 100 }).yAxis.max, 5)
  const zero = trendOption([p(0, 'ok'), p(0, 'ok')], { limit: { good: 1, poor: 5 } })
  assert.equal(zero.yAxis.max, 1)
  assert.deepEqual(zones(trendOption([p(1), p(2)])), [])
})

test('the axis of a share ends at 100 %, a small one stays readable', () => {
  const end = (max) => zoneLinesOption({}, { names: {}, colors: {}, atLeast: 5, ceiling: 100 }).yAxis.max({ max })
  assert.deepEqual([end(0), end(30), end(81), end(100)], [5, null, 100, 100])
  assert.equal(zoneLinesOption({}, { names: {}, colors: {} }).yAxis.max({ max: 500 }), null)
})
