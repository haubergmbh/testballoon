import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gateAccountItems, gateRunner, gateToolSettings, canStartRun, editionKey } from '../src/features.js'

const ITEMS = [{ key: 'account' }, { key: 'settings' }]

test('an unknown config keeps everything', () => {
  assert.equal(gateAccountItems(ITEMS, undefined), ITEMS)
})

test('general settings: with a control or with the local runner', () => {
  assert.deepEqual(gateAccountItems(ITEMS, false), [{ key: 'account' }])
  assert.deepEqual(gateAccountItems(ITEMS, false, true), ITEMS)
})

test('tool settings: with a control or with the local runner', () => {
  const all = [
    { key: '' },
    { key: 'smoke', children: [{ key: 'other' }, { key: 'settings-smoke' }] },
    ...['load', 'security', 'accessibility', 'lighthouse'].map((k) => ({ key: k, children: [{ key: `settings-${k}` }] })),
  ]
  const shown = (opts) => gateToolSettings(all, opts).flatMap((s) => (s.children || []).map((c) => c.key))
  const every = shown({ controlOn: null })
  assert.equal(every.length, 6)
  assert.deepEqual(shown({ controlOn: true }), every)
  assert.deepEqual(shown({ controlOn: false, localRuns: true }), every) // each page holds the AI prompt of its section
  assert.deepEqual(shown({ controlOn: false, localRuns: false }), ['other'])
})

test('runner page only when the server enables it', () => {
  const items = [{ key: 'account' }, { key: 'runner' }]
  assert.deepEqual(gateRunner(items, false), [{ key: 'account' }])
  assert.deepEqual(gateRunner(items, undefined), [{ key: 'account' }])
  assert.deepEqual(gateRunner(items, true), items)
  const withDomains = [...items, { key: 'domains' }]
  assert.deepEqual(gateRunner(withDomains, true), withDomains)
  assert.deepEqual(gateRunner(withDomains, false, true, true), [{ key: 'account' }, { key: 'domains' }])
  assert.deepEqual(gateRunner(withDomains, false, true, false), [{ key: 'account' }])
  assert.deepEqual(gateRunner(withDomains, false), [{ key: 'account' }])
})

test('run buttons: kinds of the local runner, else the control decides', () => {
  const local = { canTrigger: false, targetUnverified: false, localRuns: true }
  assert.deepEqual(
    ['qa', 'accessibility', 'lighthouse', 'security', 'performance', 'scope'].map((k) => canStartRun(k, local)),
    [true, true, true, true, true, false],
  )
  assert.equal(canStartRun('performance', { canTrigger: true, targetUnverified: false, localRuns: false }), true)
  assert.equal(canStartRun('qa', { canTrigger: true, targetUnverified: true, localRuns: false }), false)
  assert.equal(canStartRun('qa', { canTrigger: false, targetUnverified: false, localRuns: false }), false)
})

test('edition: an Enterprise installation without a license is not called open source', () => {
  assert.deepEqual([null, {}, { edition: 'os' }, { edition: 'enterprise' }, { edition: 'os', unlicensed: true }].map(editionKey), [
    '',
    '',
    'edition.os',
    'edition.enterprise',
    'edition.unlicensed',
  ])
})
