import test from 'node:test'
import assert from 'node:assert/strict'
import { bands, certOf, pathOf, stateOf, verdictOf } from '../src/monitorstate.js'
import { DICT } from '../src/i18n.js'

const NOW = 1_800_000_000
const DAY = 86400
const good = {
  paused: false,
  limited: false,
  proven: true,
  interval_s: 300,
  last_at: NOW - 100,
  fails: 0,
  slow: 0,
  last_ms: 200,
  last_reason: '',
  down_since: null,
  cert_from: NOW - 10 * DAY,
  cert_until: NOW + 80 * DAY,
}
const at = (more) => {
  const { state, key } = stateOf({ ...good, ...more }, NOW)
  return `${state} ${key}`
}

test('state of one check: what is not checked is never good', () => {
  assert.equal(at({}), 'ok ok')
  assert.equal(at({ paused: true, down_since: 1 }), 'unknown paused')
  assert.equal(at({ limited: true }), 'unknown limited')
  assert.equal(at({ proven: false }), 'unknown unproven')
  assert.equal(at({ last_at: null }), 'unknown waiting')
  assert.equal(at({ last_at: NOW - 900 }), 'unknown stale')
  assert.equal(at({ last_at: NOW - 900, down_since: 1 }), 'unknown stale')
  assert.equal(at({ down_since: NOW - 60, down_reason: 'dns' }), 'down down')
  assert.equal(at({ fails: 1 }), 'warn failing')
  assert.equal(at({ resting: true, down_since: 1 }), 'unknown resting')
  assert.equal(at({ fails: 1, wait_s: 900 }), 'warn later')
  assert.equal(at({ last_at: NOW - 3700, wait_s: 3600, down_since: 1 }), 'down down') // a kind of a plugin may wait longer
  assert.equal(at({ slow: 2 }), 'ok ok')
  assert.equal(at({ slow: 3 }), 'warn slow')
})

test('certificate: days, and shares of a short life', () => {
  const cert = (life, left) => certOf({ cert_from: NOW - (life - left) * DAY, cert_until: NOW + left * DAY }, NOW).state
  assert.deepEqual(
    [cert(365, 31), cert(365, 29), cert(365, 14), cert(365, 13), cert(90, 31), cert(90, 13), cert(365, -1)],
    ['ok', 'warn', 'warn', 'down', 'ok', 'down', 'down'],
  )
  assert.deepEqual([cert(6, 5), cert(6, 1), cert(6, 0)], ['ok', 'warn', 'down'])
  assert.equal(certOf({}, NOW).state, 'unknown')
  assert.equal(at({ cert_from: NOW - 85 * DAY, cert_until: NOW + 5 * DAY }), 'down cert')
  assert.equal(at({ cert_from: NOW - 85 * DAY, cert_until: NOW + 5 * DAY, cert_check: false }), 'ok ok')
})

test('verdict: the worst one counts, paused ones do not', () => {
  const bad = { ...good, down_since: 1 }
  assert.deepEqual(verdictOf([good, bad, { ...bad, paused: true }], NOW), { state: 'down', key: 'down', n: 1, total: 2 })
  assert.equal(verdictOf([good, { ...good, last_at: null }], NOW).state, 'unknown')
  assert.equal(verdictOf([{ ...good, paused: true }], NOW).key, 'none')
  const self = { ...good, kind: 'self' }
  assert.equal(verdictOf([self, { ...bad, paused: true }], NOW).key, 'none') // says nothing about a website
  assert.deepEqual(verdictOf([{ ...self, down_since: 1 }], NOW), { state: 'down', key: 'self', n: 1, total: 1 })
})

test('bands: gaps only between results and never for the running step', () => {
  const p = (i, n) => ({ t: NOW + i * 900, n })
  const got = bands(
    [p(0, 0), p(1, 2), p(2, 0), p(3, 0), p(4, 1), p(5, 0)],
    900,
    [
      { started_at: NOW - 50, ended_at: NOW + 100 },
      { started_at: NOW + 4000, ended_at: null },
      { started_at: NOW - 900, ended_at: NOW - 800 },
    ],
    NOW + 5 * 900 + 10,
  )
  assert.deepEqual(got.gaps, [[(NOW + 1800) * 1000, (NOW + 3600) * 1000]])
  assert.deepEqual(got.down, [
    [NOW * 1000, (NOW + 100) * 1000],
    [(NOW + 4000) * 1000, (NOW + 4510) * 1000],
  ])
  assert.deepEqual(bands([], 900, [], NOW), { down: [], gaps: [] })
})

test('page of the domain from what was typed', () => {
  for (const [text, path] of [
    ['', '/'],
    ['shop', '/shop'],
    ['/a b?q=ä', '/a%20b?q=%C3%A4'],
    ['https://a.example/x#y', '/x'],
    ['https://b.example/', ''],
    ['http://a.example/', ''],
    ['//b.example/x', ''],
    ['https://u@a.example/', ''],
    ['https://a.example:8443/', ''],
    ['javascript:alert(1)', ''],
  ]) {
    assert.equal(pathOf(text, 'a.example'), path, text)
  }
})

test('every text exists in both languages, every state and reason has one', () => {
  for (const k of ['ok', 'down', 'failing', 'slow', 'cert', 'paused', 'limited', 'unproven', 'waiting', 'stale', 'resting', 'later'])
    assert.ok(DICT['mon.is.' + k], k)
  for (const r of ['dns', 'blocked', 'connect', 'timeout', 'certificate', 'status', 'redirect', 'text', 'service', 'other'])
    assert.ok(DICT['mon.reason.' + r], r)
})
