import test from 'node:test'
import assert from 'node:assert/strict'
import { notices } from '../scripts/third-party-notices.mjs'

test('every bundled package is listed with its license text', () => {
  const all = notices()
  for (const name of ['react', 'echarts', 'bootstrap', 'zrender']) {
    const entry = all.find((n) => n.startsWith(`${name} `))
    assert.match(entry || '', /^License: \S+/m, name)
    assert.match(entry, /copyright/i, name)
  }
})

test('packages without a license file are known', () => {
  const without = notices()
    .filter((n) => n.includes('has no license file'))
    .map((n) => n.split(' ')[0])
  assert.deepEqual(without, ['size-sensor'])
})
