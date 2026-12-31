import test from 'node:test'
import assert from 'node:assert/strict'
import { systemState } from '../src/servicelights.js'

const of = (...states) => systemState(states.map((state) => ({ state })))

test('the worst service decides', () => {
  assert.deepEqual(of('ok', 'ok'), { state: 'ok', running: 2, total: 2 })
  assert.deepEqual(of('ok', 'warn'), { state: 'warn', running: 1, total: 2 })
  assert.equal(of('unknown', 'warn', 'down').state, 'down')
  assert.equal(of('ok', 'unknown').state, 'unknown')
  assert.equal(systemState(undefined).state, 'unknown')
})
