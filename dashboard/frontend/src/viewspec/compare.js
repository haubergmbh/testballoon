// Pure rules of a run comparison: which values each section compares, what counts as better, the overall
// result and the order of the runs. No React/DOM, tested in test/compare.test.mjs.
import { SEVERITY_ORDER } from './severity.js'
import { getPath } from './bind.js'
import { siteOf } from '../site.js'
import { parseTs } from '../time.js'

const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v))
const round = (v, digits) => (v == null ? null : Number(v.toFixed(digits)))

function passRate(r) {
  const rate = num(getPath(r, 'kpis.pass_rate'))
  if (rate != null) return rate * 100
  const total = (num(r.passed) || 0) + (num(r.failed) || 0)
  return total > 0 ? (100 * (num(r.passed) || 0)) / total : null
}

const kpi = (path) => (r) => num(getPath(r, 'kpis.' + path))
// A scanner leaves out empty levels: a missing one is 0, unless the run has no counts at all.
const severity = (level) => (r) => {
  const counts = getPath(r, 'kpis.severity_counts')
  return counts ? num(counts[level]) || 0 : null
}

// better: 1 = higher is better, -1 = lower is better, 0 = neutral (shown, never judged). param = a setting of the run.
const DURATION = { labelKey: 'cmp.m.duration', better: 0, fmt: 'dur', get: (r) => num(r.duration_ms) }
const SEVERITIES = SEVERITY_ORDER.filter((s) => s !== 'info').map((s) => ({ labelKey: 'sev.' + s, better: -1, get: severity(s) }))
const METRICS = {
  smoke: [
    { labelKey: 'cmp.m.passRate', better: 1, unit: '%', digits: 1, get: passRate },
    { labelKey: 'cmp.m.failed', better: -1, get: (r) => num(r.failed) },
    DURATION,
  ],
  load: [
    { labelKey: 'cmp.m.threads', better: 0, param: true, get: kpi('params.threads') },
    { labelKey: 'cmp.m.rampup', better: 0, param: true, unit: 's', get: kpi('params.rampup') },
    { labelKey: 'cmp.m.loadDuration', better: 0, param: true, unit: 's', get: kpi('params.duration') },
    { labelKey: 'cmp.m.zone', better: 0, param: true, fmt: 'text', get: (r) => getPath(r, 'kpis.params.zone') || null },
    { labelKey: 'cmp.m.rps', better: 1, unit: '/s', digits: 1, get: kpi('rps') },
    { labelKey: 'cmp.m.avg', better: -1, unit: 'ms', get: kpi('avg_ms') },
    { labelKey: 'cmp.m.max', better: -1, unit: 'ms', get: kpi('max_ms') },
    { labelKey: 'cmp.m.errors', better: -1, unit: '%', digits: 1, get: kpi('error_pct') },
  ],
  security: [...SEVERITIES, DURATION],
  accessibility: [...SEVERITIES, DURATION],
  lighthouse: [
    { labelKey: 'rs.lh.cat.performance', better: 1, get: kpi('scores.performance') },
    { labelKey: 'rs.lh.cat.seo', better: 1, get: kpi('scores.seo') },
    { labelKey: 'rs.lh.cat.best-practices', better: 1, get: kpi('scores.best-practices') },
    { labelKey: 'seo.m.lcp_ms', better: -1, unit: 'ms', get: kpi('cwv.lcp_ms') },
    { labelKey: 'seo.m.cls', better: -1, digits: 3, get: kpi('cwv.cls') },
    { labelKey: 'seo.m.tbt_ms', better: -1, unit: 'ms', get: kpi('cwv.tbt_ms') },
    { labelKey: 'seo.m.fcp_ms', better: -1, unit: 'ms', get: kpi('cwv.fcp_ms') },
    { labelKey: 'seo.m.si_ms', better: -1, unit: 'ms', get: kpi('cwv.si_ms') },
  ],
}

const timeOf = (r) => {
  const { date } = parseTs(r.created_at)
  return date ? date.getTime() : 0
}
const byTime = (a, b) => timeOf(a) - timeOf(b)

// Oldest run first; it is the baseline unless another run is named.
export function orderRuns(runs, baseline = '') {
  const sorted = [...runs].sort(byTime)
  const base = sorted.find((r) => r.run_uuid === baseline)
  return base ? [base, ...sorted.filter((r) => r !== base)] : sorted
}

// The run that is judged against the baseline (the first run): the newest of the others.
export function newestOther(runs) {
  return runs.length < 2 ? null : [...runs.slice(1)].sort(byTime).at(-1)
}

// Stopped runs checked only a part: their values are shown, but not judged.
export const isPartial = (run) => run.status === 'cancelled'

// Rows of the value table; delta is against the baseline, tone 1 = better, -1 = worse, 0 = equal or not judged.
export function metricRows(section, runs) {
  return (METRICS[section] || [])
    .map((m) => {
      const values = runs.map((r) => (m.fmt === 'text' ? m.get(r) : round(m.get(r), m.digits || 0)))
      const cells = values.map((value, i) => {
        const judged = i > 0 && m.better !== 0 && !isPartial(runs[0]) && !isPartial(runs[i]) && value != null && values[0] != null
        const delta = judged ? round(value - values[0], m.digits || 0) : 0
        return { value, delta, tone: Math.sign(delta * m.better) }
      })
      return { ...m, cells }
    })
    .filter((row) => row.cells.some((c) => c.value != null))
}

// Overall result, newest run against the baseline: better | worse | mixed | same, or '' when nothing can be compared.
export function compareScore(section, runs) {
  const last = runs.indexOf(newestOther(runs))
  const score = { better: 0, worse: 0, equal: 0, verdict: '' }
  if (last < 1 || isPartial(runs[0]) || isPartial(runs[last])) return score
  for (const row of metricRows(section, runs)) {
    const cell = row.cells[last]
    if (row.better === 0 || cell.value == null || row.cells[0].value == null) continue
    score[cell.tone > 0 ? 'better' : cell.tone < 0 ? 'worse' : 'equal'] += 1
  }
  const { better, worse, equal } = score
  if (better + worse + equal > 0) score.verdict = better > worse ? 'better' : worse > better ? 'worse' : better ? 'mixed' : 'same'
  return score
}

export const VERDICT_BADGE = {
  better: 'text-bg-success',
  worse: 'text-bg-danger',
  mixed: 'text-bg-warning',
  same: 'text-bg-secondary',
}

// Runs with different settings (load test) are only comparable to a degree.
export function paramsDiffer(section, runs) {
  return metricRows(section, runs).some((row) => row.param && new Set(row.cells.map((c) => c.value)).size > 1)
}

// The run before this one of the same test on the same site, or null.
export function previousRun(run, runs) {
  if (isPartial(run)) return null
  const older = (runs || []).filter(
    (r) =>
      r.run_uuid && !isPartial(r) && r.run_uuid !== run.run_uuid && r.suite === run.suite && siteOf(r.target) === siteOf(run.target) && timeOf(r) < timeOf(run),
  )
  return older.sort(byTime).at(-1) || null
}
