import test from 'node:test'
import assert from 'node:assert/strict'
import { originLabel, sectionLabel } from '../src/labels.js'
import { requestErrText, startErrText } from '../src/runerror.js'

const DICT = { 'run.err.no_ticket': 'no ticket', 'trig.errGate': 'no credit', 'trig.errStart': 'not started', 'run.err.noAnswer': 'no answer' }
const t = (k, v) => DICT[k] || (v ? k + ':' + v.code : k)

test('every suite carries the name of its section in the menu', () => {
  assert.deepEqual(
    ['custom', 'e2e', 'scope', 'qa'].map((s) => sectionLabel(t, s)),
    Array(4).fill('sec.qa'),
  )
  assert.equal(sectionLabel(t, 'basecheck'), 'sec.security')
  assert.equal(sectionLabel(t, 'a11y'), 'sec.accessibility')
  assert.equal(sectionLabel(t, 'other'), 'other')
})

test('the trigger of a run keeps its own name', () => {
  assert.equal(originLabel(t, undefined), 'origin.manual')
  assert.equal(originLabel(t, 'webhook:deploy:main'), 'origin.webhook: deploy:main')
  assert.equal(originLabel(t, 'self_heal'), 'self_heal')
})

test('a failed request is explained and free text never shown', () => {
  for (const code of ['HTTP 502', 'start_failed', 'Failed to fetch', '', undefined]) assert.equal(requestErrText(t, code), 'no answer')
  assert.equal(requestErrText(t, 'gate'), 'no credit')
  assert.equal(requestErrText(t, 'no_ticket'), 'no ticket')
  assert.equal(requestErrText(t, 'invalid_spec'), 'run.err.code:invalid_spec')
  assert.equal(startErrText(t, 'constructor'), 'not started')
})
