import test from 'node:test'
import assert from 'node:assert/strict'
import { checkDelay, createRenewer, expiredUrl, RENEW_EVERY_MS } from '../src/session.js'

test('the expired page keeps the language and the current page', () => {
  assert.equal(expiredUrl('/security/settings', 'de'), '/logout?expired=1&lang=de&return=%2Fsecurity%2Fsettings')
  assert.equal(expiredUrl('/', 'fr'), '/logout?expired=1&lang=en&return=%2F')
})

test('the check runs after the end and never overflows', () => {
  assert.equal(checkDelay(10), 11000)
  assert.equal(checkDelay(1e9), 2147483647)
})

test('activity renews the session, but not on every click', () => {
  let time = 0
  let calls = 0
  const onActivity = createRenewer(
    () => {
      calls += 1
    },
    () => time,
  )
  onActivity()
  assert.equal(calls, 0)
  time = RENEW_EVERY_MS
  onActivity()
  onActivity()
  assert.equal(calls, 1)
})
