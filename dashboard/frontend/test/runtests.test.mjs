import test from 'node:test'
import assert from 'node:assert/strict'
import { taskRun, testLabel, testOf } from '../src/runtests.js'

const RUNS = ['scope', 'smoke', 'custom', 'e2e'].map((suite, id) => ({ id, suite }))

test('QA suites map to the tests the user knows', () => {
  assert.deepEqual(RUNS.map(testOf), ['companion', 'standard', 'saved', 'standard'])
  assert.equal(testOf({ suite: 'security' }), '')
  assert.equal(
    testLabel({ suite: 'e2e' }, (k) => k),
    'test.standard',
  )
  assert.equal(
    testLabel({ suite: 'security' }, (k) => k),
    'sec.security',
  )
  assert.equal(
    testLabel({ suite: 'basecheck' }, (k) => k),
    'run.kind.basecheck',
  )
  assert.equal(
    testLabel({}, (k) => k),
    '',
  )
})

test('a role comparison and a crawl have their own names', () => {
  const roles = (labels) => ({ labels, pages: [] })
  assert.equal(testOf({ suite: 'scope', kpis: { roles: roles(['guest', 'student']) } }), 'roles')
  assert.equal(testOf({ suite: 'scope', kpis: { roles: roles(['account']), crawl: {} } }), 'crawl')
  assert.equal(testOf({ suite: 'scope', kpis: { crawl: { given: true, stopped: true } } }), 'companion') // stopped, its pages were listed
  assert.equal(testOf({ suite: 'scope', kpis: { roles: roles(['student']) } }), 'companion')
  assert.equal(testOf({ suite: 'accessibility', kpis: { roles: roles(['guest', 'student']) } }), '')
})

test('waiting and running tasks have the names of their runs', () => {
  const name = (task) => testLabel(taskRun(task), (k) => k)
  assert.equal(name({ kind: 'qa', suite: 'scope', crawl: false, roles: ['guest', 'student'] }), 'test.roles')
  assert.equal(name({ kind: 'qa', suite: 'scope', crawl: true, roles: ['guest', 'student'] }), 'test.crawl')
  assert.equal(name({ kind: 'qa', suite: 'scope', crawl: true, shots: true, roles: ['student'] }), 'test.allpages: test.role.student')
  assert.equal(name({ kind: 'qa', suite: 'scope', crawl: true, shots: true, roles: [] }), 'test.allpages')
  assert.equal(
    testLabel({ suite: 'scope', kpis: { crawl: { as: 'student' }, roles: { labels: ['account'] } } }, (k) => k),
    'test.allpages: student',
  )
  assert.equal(testOf({ suite: 'scope', kpis: { crawl: { as: 'student', shots: 3 } } }), 'allpages')
  assert.equal(name({ kind: 'qa', suite: 'custom' }), 'test.saved')
  assert.equal(name({ kind: 'security' }), 'sec.security')
  assert.equal(name({ kind: 'qa' }), 'sec.qa')
})
