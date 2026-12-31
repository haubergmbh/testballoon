import { test } from 'node:test'
import assert from 'node:assert/strict'
import { neighbours } from '../src/neighbours.js'

const run = (id, day) => ({ run_uuid: id, created_at: `2026-12-${day}T08:00:00Z` })
const runs = [run('c', 23), run('a', 21), run('b', 22)]
const ids = (open) => {
  const { before, after } = neighbours(runs, open)
  return [before?.run_uuid, after?.run_uuid]
}

test('neighbours: the runs right before and after by time, whatever the order of the list', () => {
  assert.deepEqual(ids('b'), ['a', 'c'])
  assert.deepEqual(ids('a'), [undefined, 'b'])
  assert.deepEqual(ids('c'), ['b', undefined])
  assert.deepEqual(ids('unknown'), [undefined, undefined])
})
