// Schema-guard tests for the QA runner's result-contract helpers. No browser, no real report —
// pure logic, so it runs in the lightweight CI gate (node --test).
// Proves the Playwright-report schema-guard trips on a reporter format change instead of trusting 0/0/0.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectTests, schemaOkForReport, playwrightVersion, deriveStats } from '../lib/pw-contract.mjs'

const wellFormed = {
  config: { version: '1.66.1' },
  stats: { expected: 3, unexpected: 1, skipped: 0, flaky: 1, duration: 1234 },
  suites: [
    {
      specs: [{ tests: [{ status: 'expected', results: [{}] }] }],
      suites: [{ specs: [{ tests: [{ status: 'flaky', results: [{}, {}] }] }] }],
    },
  ],
}

test('schemaOkForReport: all four numeric stats keys present → valid', () => {
  assert.equal(schemaOkForReport(wellFormed), true)
})

test('schemaOkForReport: a renamed/missing/non-numeric stats key trips the guard', () => {
  // The exact drift this guards against: Playwright renames `unexpected` or drops `duration`.
  assert.equal(schemaOkForReport({ stats: { expected: 1, skipped: 0, duration: 5 } }), false) // no unexpected
  assert.equal(schemaOkForReport({ stats: { expected: '1', unexpected: 0, skipped: 0, duration: 5 } }), false)
  assert.equal(schemaOkForReport({}), false)
  assert.equal(schemaOkForReport(null), false)
})

test('playwrightVersion: reads config.version, null when absent', () => {
  assert.equal(playwrightVersion(wellFormed), '1.66.1')
  assert.equal(playwrightVersion({ stats: {} }), null)
  assert.equal(playwrightVersion({ config: {} }), null)
})

test('deriveStats: flaky counts as passed (not a fail)', () => {
  const d = deriveStats(wellFormed)
  assert.equal(d.passed, 4) // 3 expected + 1 flaky
  assert.equal(d.failed, 1)
  assert.equal(d.skipped, 0)
  assert.equal(d.duration, 1234)
})

test('deriveStats: a purely-flaky run is NOT a failure', () => {
  const d = deriveStats({ stats: { expected: 0, unexpected: 0, skipped: 0, flaky: 2, duration: 10 } })
  assert.equal(d.passed, 2)
  assert.equal(d.failed, 0)
})

test('deriveStats: missing stats clamp to zero (no NaN)', () => {
  const d = deriveStats({})
  assert.deepEqual(d, { passed: 0, failed: 0, skipped: 0, duration: 0 })
})

test('collectTests: flattens the nested suites → specs → tests tree', () => {
  const tests = collectTests(wellFormed)
  assert.equal(tests.length, 2)
  assert.equal(collectTests(null).length, 0)
})
