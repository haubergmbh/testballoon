import test from 'node:test'
import assert from 'node:assert/strict'
import { monitorTile, tileOf, zonePosition } from '../src/areatile.js'
import { byUrgency } from '../src/monitorstate.js'
import { RESULT_SECTIONS } from '../src/resultsections.js'

const t = (key, vars) => key + (vars ? JSON.stringify(vars) : '')
const tile = (key, run, findings = []) => {
  const view = RESULT_SECTIONS[key].view(run, findings, { t, lang: 'en', number: (v, d = 0) => Number(v).toFixed(d) })
  return { state: view.state, ...tileOf(key, run, view, t) }
}
const zone = (p) => ['down', 'warn', 'ok'][Math.min(2, Math.floor(p / 33.34))]

test('the marker stays in the third of the light', () => {
  for (const state of ['down', 'warn', 'ok']) for (const share of [-1, 0, 0.5, 1, 9]) assert.equal(zone(zonePosition(state, share)), state)
  assert.equal(zonePosition('unknown', 0.5), null)
  const load = (error_pct, avg_ms) => ({ kpis: { samples: 500, error_pct, avg_ms, rps: 9 } })
  const seo = (performance, seoScore) => ({ kpis: { scores: { performance, seo: seoScore, 'best-practices': 96 } } })
  const scan = (counts) => ({ passed: 1, failed: 0, kpis: { severity_counts: counts } })
  const finding = (severity) => [{ id: 1, name: 'X', severity, tool: 'zap', reference: 'x' }]
  const blocked = [{ id: 2, name: 'x', severity: 'low', reference: 'audit:is-crawlable', detail: 'x' }]
  for (const got of [
    tile('qa', { passed: 9, failed: 1 }),
    tile('qa', { passed: 9, failed: 0, kpis: { flaky: 2 } }),
    tile('qa', { passed: 9, failed: 0 }),
    tile('load', load(0, 300)),
    tile('load', load(9, 300)),
    tile('load', load(0, 1800)),
    tile('seo', seo(72, 95)),
    tile('seo', seo(97, 95)),
    tile('seo', seo(95, 92), blocked),
    tile('security', scan({}), finding('high')),
    tile('a11y', scan({}), finding('medium')),
    tile('security', scan({})),
  ]) {
    assert.equal(zone(got.position), got.state, JSON.stringify(got))
  }
})

test('the number is the one that decided the light', () => {
  assert.equal(tile('qa', { passed: 9, failed: 1 }).value, 9)
  assert.equal(tile('load', { kpis: { samples: 500, error_pct: 9, avg_ms: 300 } }).label, 'load.part.errors')
  assert.equal(tile('load', { kpis: { samples: 500, error_pct: 0, avg_ms: 300 } }).label, 'load.part.response')
  assert.equal(tile('seo', { kpis: { scores: { performance: 72, seo: 95 } } }).value, 72)
  assert.equal(tile('qa', { passed: 0, failed: 0 }).value, undefined)
  assert.equal(tile('load', { kpis: { samples: 3, error_pct: 0, avg_ms: 300 } }).value, undefined)
})

test('monitoring: lowest availability of the running checks', () => {
  assert.deepEqual(monitorTile([{ up: 99.9 }, { up: 96.5 }, { up: 10, paused: true }, { up: null }], 'warn').up, 96.5)
  assert.equal(monitorTile([{ up: null }], 'unknown'), null)
})

test('checks that need a look come first, the own one last', () => {
  const base = { proven: true, last_at: 100, interval_s: 60, cert_check: false }
  const list = [
    { uuid: 'self', kind: 'self', ...base },
    { uuid: 'ok', ...base },
    { uuid: 'off', ...base, paused: true },
    { uuid: 'bad', ...base, down_since: 50 },
  ]
  assert.deepEqual(
    byUrgency(list, 110).map((c) => c.uuid),
    ['bad', 'off', 'ok', 'self'],
  )
})
