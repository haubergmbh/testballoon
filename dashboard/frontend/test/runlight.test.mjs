import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { AUDITS } from '../src/audits.js'
import { lightOf } from '../src/runlight.js'

const run = (suite, status, more = {}) => ({ suite, status, passed: 3, failed: 0, kpis: {}, target: 'https://a.example/', deciding: null, ...more })
const found = (severity, more = {}) => ({ tool: 'axe', severity, name: '', reference: '', url: null, ...more })

test('a finished check shows its light, whatever status is stored', () => {
  const a11y = (deciding) => lightOf(run('accessibility', deciding ? 'failed' : 'passed', { kpis: { severity_counts: {} }, deciding }))
  assert.equal(a11y(null), 'ok')
  assert.equal(a11y([found('low')]), 'ok')
  assert.equal(a11y([found('low'), found('medium')]), 'warn')
  assert.equal(a11y([found('high')]), 'down')
  assert.equal(a11y([found('info', { reference: 'error:timeout' })]), 'down')
  assert.equal(lightOf(run('basecheck', 'failed', { kpis: { severity_counts: {} }, deciding: [found('medium', { tool: 'basecheck' })] })), 'warn')
})

test('QA: page errors make it yellow, those of other websites do not', () => {
  const qa = (more) => lightOf(run('smoke', 'passed', more))
  assert.equal(qa({}), 'ok')
  assert.equal(qa({ failed: 1, status: 'failed' }), 'down')
  assert.equal(qa({ kpis: { flaky: 1 } }), 'warn')
  assert.equal(qa({ deciding: [found('medium', { tool: 'playwright' })] }), 'warn')
  assert.equal(qa({ deciding: [found('high', { tool: 'network' })] }), 'warn')
  assert.equal(qa({ deciding: [found('medium', { tool: 'console', name: 'third-party' })] }), 'ok')
})

test('SEO and load test', () => {
  const kpis = { scores: { performance: 95, seo: 92 } }
  const seo = (more) => lightOf(run('lighthouse', 'passed', { kpis, ...more }))
  assert.equal(seo({}), 'ok')
  assert.equal(seo({ kpis: { scores: { performance: 60, seo: 92 } } }), 'warn')
  assert.equal(seo({ deciding: [found('medium', { tool: 'lighthouse', reference: 'audit:is-crawlable', url: 'https://a.example/' })] }), 'down')
  assert.equal(lightOf(run('load', 'passed', { kpis: { samples: 500, error_pct: 0, avg_ms: 200 } })), 'ok')
  assert.equal(lightOf(run('load', 'failed', { kpis: { samples: 500, error_pct: 9, avg_ms: 200 } })), 'down')
})

test('a run without a verdict keeps its status', () => {
  assert.equal(lightOf(run('accessibility', 'failed', { passed: 0 })), '')
  assert.equal(lightOf(run('smoke', 'cancelled')), '')
  assert.equal(lightOf(run('smoke', 'timed_out')), '')
  assert.equal(lightOf(run('other', 'passed')), '')
  const { deciding: _, ...task } = run('smoke', 'failed')
  assert.equal(lightOf(task), '')
})

test('the server sends every audit that turns a part red', () => {
  const sql = readFileSync(new URL('../../resultqueries.py', import.meta.url), 'utf8')
  const sent = sql.match(/audit:\(([^)]+)\)/)[1].split('|')
  const blocking = Object.keys(AUDITS).filter((id) => AUDITS[id].blocks)
  assert.deepEqual(sent.sort(), blocking.sort())
})
