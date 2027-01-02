import test from 'node:test'
import assert from 'node:assert/strict'
import { missingProof } from '../src/proof.js'

test('own domains: everything that is not proven is marked, nothing while the list is not known', () => {
  const missing = missingProof({ local: true, proven: ['a.example'] })
  assert.deepEqual(['a.example', 'b.example', ''].map(missing), [false, true, false])
  assert.equal(missingProof({ local: true, proven: [] })('a.example'), true)
  for (const proven of [undefined, null]) assert.equal(missingProof({ local: true, proven })('a.example'), false)
})

test('a control answers for its main domain only', () => {
  const ownership = { has_domain: true, verified: false }
  const missing = missingProof({ local: false, ownership, main: 'a.example' })
  assert.deepEqual(['a.example', 'b.example', ''].map(missing), [true, false, false])
  assert.equal(missingProof({ local: false, ownership: { ...ownership, verified: true }, main: 'a.example' })('a.example'), false)
  assert.equal(missingProof({ local: false, ownership: null, main: 'a.example' })('a.example'), false)
  assert.equal(missingProof({ local: false, ownership, main: '' })(''), false)
})
