import test from 'node:test'
import assert from 'node:assert/strict'
import { endReason, finishedFirst, leftQueue, tasksOf, withoutResult } from '../src/runqueue.js'

test('a run that is no longer open has left the queue', () => {
  assert.deepEqual(leftQueue(['a', 'b'], [{ task_uuid: 'b' }]), ['a'])
})

test('nothing leaves on the first poll or while runs stay open', () => {
  assert.deepEqual(leftQueue([], [{ task_uuid: 'a' }]), [])
  assert.deepEqual(leftQueue(['a'], [{ task_uuid: 'a' }, { task_uuid: 'c' }]), [])
})

test('a run whose result is already there is not shown as waiting', () => {
  const open = [{ task_uuid: 'a' }, { task_uuid: 'b' }]
  assert.deepEqual(withoutResult(open, new Set(['a'])), [{ task_uuid: 'b' }])
  assert.deepEqual(withoutResult(open, new Set()), open)
})

test('a section takes its own open and ended tasks, QA also the companion test', () => {
  const task = (task_uuid, kind, status) => ({ task_uuid, kind, status })
  const tasks = [
    task('a', 'qa', 'queued'),
    task('b', 'scope', 'Running'),
    task('c', 'security', 'queued'),
    task('d', 'qa', 'timed_out'),
    task('e', 'qa', 'succeeded'),
    task('f', 'qa', 'cancelled'),
  ]
  const ids = (rows) => rows.map((r) => r.task_uuid)
  assert.deepEqual(
    [ids(tasksOf(tasks, 'qa').open), ids(tasksOf(tasks, 'qa').ended)],
    [
      ['a', 'b'],
      ['d', 'f'],
    ],
  )
  assert.deepEqual([ids(tasksOf(tasks, 'security').open), ids(tasksOf(tasks, 'security').ended)], [['c'], []])
})

test("tasksOf: kind 'all' takes every section", () => {
  const tasks = [
    { kind: 'qa', status: 'queued' },
    { kind: 'security', status: 'running' },
    { kind: 'scope', status: 'failed' },
  ]
  const { open, ended } = tasksOf(tasks, 'all')
  assert.deepEqual([open.map((r) => r.kind), ended.map((r) => r.kind)], [['qa', 'security'], ['scope']])
})

test('a stopped test needs no reason, a failed one always has one', () => {
  const t = (key) => key
  assert.equal(endReason(t, { status: 'cancelled', error_code: 'cancelled' }), '')
  assert.equal(endReason(t, { status: 'failed', safe_error: 'No answer.' }), 'No answer.')
  assert.equal(endReason(t, { status: 'failed' }), 'err.failedChecks')
})

test('a test that was complete before its stop arrived is named', () => {
  const asked = new Set(['a', 'b'])
  const run = (run_uuid, status, suite = 'accessibility') => ({ run_uuid, status, suite })
  assert.equal(finishedFirst(asked, [run('x', 'passed'), run('a', 'cancelled'), run('b', 'failed', 'load')]), null)
  assert.equal(finishedFirst(asked, [run('a', 'cancelled'), run('b', 'failed')]).run_uuid, 'b')
})
