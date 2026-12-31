import test from 'node:test'
import assert from 'node:assert/strict'
import { DICT } from '../src/i18n.js'
import { planErrorKey, plansSupported, sortPlanFiles } from '../src/loadplan.js'

test('the .jmx file is the plan, the others are its data', () => {
  const [csv, jmx] = [{ name: 'users.csv' }, { name: 'Shop.JMX' }]
  assert.deepEqual(sortPlanFiles([csv, jmx]), { plan: jmx, data: [csv] })
  assert.equal(sortPlanFiles([csv]).plan, null)
})

test('every refusal has a text, unknown ones a general one', () => {
  for (const code of ['too_large', 'unsupported', 'other_site', 'data_missing', 'no_domain', 'cred_key_missing', '<b>']) {
    assert.ok(DICT[planErrorKey(code)], code)
  }
  assert.equal(planErrorKey('<b>'), 'plan.err.not_a_plan')
})

test('plans need an engine that takes them', () => {
  assert.equal(plansSupported([]), false)
  assert.equal(plansSupported([{ zone: 'nbg1' }, { zone: 'ash', plans: true }]), true)
})
