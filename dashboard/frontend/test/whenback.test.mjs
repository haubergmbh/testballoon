import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AWAY, isAway, loadWhenBack } from '../src/whenback.js'

// Runs loadWhenBack over the given answers; every wait ends at once and is recorded.
async function play(answers, stopAfter = Infinity) {
  const log = []
  const waits = []
  let n = 0
  const read = () => {
    const a = answers[Math.min(n++, answers.length - 1)]
    return a instanceof Error ? Promise.reject(a) : Promise.resolve(a)
  }
  let stop = () => {}
  const later = (fn, ms) => {
    waits.push(ms)
    if (waits.length >= stopAfter) stop()
    setImmediate(fn)
  }
  stop = loadWhenBack(read, { onData: (r) => log.push(r), onWait: () => log.push('wait'), onFail: (e) => log.push(e.message) }, later)
  for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r))
  return { log, waits, reads: n }
}
const away = new Error(AWAY)

test('asks again until the settings are there', async () => {
  const { log, waits } = await play([away, away, { config: 1 }])
  assert.deepEqual(log, ['wait', 'wait', { config: 1 }])
  assert.deepEqual(waits, [3000, 5000])
})

test('what the dashboard keeps itself is shown while it asks again', async () => {
  const { log } = await play([{ config: 1, offline: true }, { config: 2 }])
  assert.deepEqual(log, [{ config: 1, offline: true }, 'wait', { config: 2 }])
})

test('any other error fails at once', async () => {
  const { log, waits } = await play([new Error('bad_kind')])
  assert.deepEqual([log, waits], [['bad_kind'], []])
  assert.equal(isAway(new Error('bad_kind')), false)
})

test('gives up after about 15 minutes', async () => {
  const { log, waits } = await play([away])
  assert.equal(log.at(-1), AWAY)
  const total = waits.reduce((a, b) => a + b, 0) / 60000
  assert.ok(total > 13 && total < 16, String(total))
})

test('a closed page asks no more', async () => {
  const { reads } = await play([away], 2)
  assert.equal(reads, 2)
})
