import test from 'node:test'
import assert from 'node:assert/strict'
import { compareScore, metricRows, newestOther, orderRuns, paramsDiffer, previousRun } from '../src/viewspec/compare.js'
import { DICT } from '../src/i18n.js'

const run = (id, day, extra = {}) => ({ run_uuid: id, created_at: `2026-12-${day}T08:00:00Z`, suite: 'security', target: 'https://a.example', ...extra })
const sev = (critical, high = 0) => ({ kpis: { severity_counts: { critical, high } } })
const ids = (runs) => runs.map((r) => r.run_uuid)

test('the oldest run is the baseline, whatever was ticked first', () => {
  const [a, b, c] = [run('a', 10), run('b', 12), run('c', 14)]
  assert.deepEqual(ids(orderRuns([c, a, b])), ['a', 'b', 'c'])
  assert.deepEqual(ids(orderRuns([a, b, c], 'b')), ['b', 'a', 'c'])
  assert.equal(newestOther([c, a, b]).run_uuid, 'b')
  assert.equal(newestOther([a]), null)
})

test('fewer findings are better, a missing level counts as zero', () => {
  const runs = [run('a', 10, sev(2, 1)), run('b', 12, { kpis: { severity_counts: { high: 1 } } })]
  assert.deepEqual(compareScore('security', runs), { better: 1, worse: 0, equal: 3, verdict: 'better' })
  assert.deepEqual(compareScore('security', [...runs].reverse()).verdict, 'worse')
  assert.equal(compareScore('security', [run('a', 10, sev(1, 0)), run('b', 12, sev(0, 1))]).verdict, 'mixed')
  assert.equal(compareScore('security', [run('a', 10, sev(1)), run('b', 12, sev(1))]).verdict, 'same')
  assert.equal(compareScore('security', [run('a', 10), run('b', 12)]).verdict, '')
})

test('the duration is shown but never judged', () => {
  const runs = [run('a', 10, { ...sev(1), duration_ms: 1000 }), run('b', 12, { ...sev(1), duration_ms: 90000 })]
  assert.equal(compareScore('security', runs).verdict, 'same')
  assert.equal(metricRows('security', runs).at(-1).cells[1].tone, 0)
})

test('lighthouse compares scores and load times', () => {
  const lh = (performance, cls) => ({ kpis: { scores: { performance }, cwv: { cls } } })
  const rows = metricRows('lighthouse', [run('a', 10, lh(60, 0.1234)), run('b', 12, lh(80, 0.05))])
  assert.deepEqual(
    rows.map((r) => [r.labelKey, r.cells[1].tone]),
    [
      ['rs.lh.cat.performance', 1],
      ['seo.m.cls', 1],
    ],
  )
  assert.equal(rows[1].cells[1].delta, -0.073)
})

test('a load test names different settings', () => {
  const load = (threads, rps) => ({ kpis: { rps, params: { threads } } })
  assert.equal(paramsDiffer('load', [run('a', 10, load(5, 10)), run('b', 12, load(50, 90))]), true)
  assert.equal(paramsDiffer('load', [run('a', 10, load(5, 10)), run('b', 12, load(5, 90))]), false)
  assert.equal(paramsDiffer('load', [run('a', 10, { kpis: { rps: 1 } }), run('b', 12, load(5, 90))]), true)
  assert.equal(compareScore('load', [run('a', 10, load(5, 10)), run('b', 12, load(50, 90))]).better, 1)
})

test('the previous run is the last older one of the same test and site', () => {
  const list = [
    run('d', 14),
    run('c', 13, { target: 'b.example' }),
    run('b', 12, { target: 'a.example/x' }),
    run('a', 10),
    run('e', 13, { suite: 'basecheck' }),
  ]
  assert.equal(previousRun(list[0], list).run_uuid, 'b')
  assert.equal(previousRun(list[3], list), null)
})

test('every value of every section has a name', () => {
  const full = run('a', 10, {
    passed: 1,
    failed: 0,
    duration_ms: 1,
    kpis: {
      rps: 1,
      avg_ms: 1,
      max_ms: 1,
      error_pct: 1,
      severity_counts: {},
      params: { threads: 1, rampup: 1, duration: 1, zone: 'nbg1' },
      scores: { performance: 1, seo: 1, 'best-practices': 1 },
      cwv: { lcp_ms: 1, cls: 1, tbt_ms: 1, fcp_ms: 1, si_ms: 1 },
    },
  })
  for (const [section, count] of [
    ['smoke', 3],
    ['load', 8],
    ['security', 5],
    ['accessibility', 5],
    ['lighthouse', 8],
  ]) {
    const names = metricRows(section, [full]).map((m) => m.labelKey)
    assert.equal(names.length, count, section)
    assert.deepEqual(
      names.filter((k) => !DICT[k]),
      [],
      section,
    )
  }
})

test('a stopped run is shown but never judged', () => {
  const [a, b, c] = [run('a', 10, sev(2)), run('b', 12, { ...sev(0), status: 'cancelled' }), run('c', 14, sev(1))]
  assert.equal(compareScore('security', [a, b]).verdict, '')
  assert.equal(compareScore('security', [b, c]).verdict, '')
  assert.equal(compareScore('security', [a, b, c]).verdict, 'better')
  assert.deepEqual(
    metricRows('security', [a, b])[0].cells.map((x) => [x.value, x.tone === 0]),
    [
      [2, true],
      [0, true],
    ],
  )
  assert.equal(previousRun(c, [a, b, c]).run_uuid, 'a')
  assert.equal(previousRun(b, [a, b, c]), null)
})
