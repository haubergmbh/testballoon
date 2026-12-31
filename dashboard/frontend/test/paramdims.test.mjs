import { test } from 'node:test'
import assert from 'node:assert/strict'
import { csvValues, dimsToRows, rowsToDims, sourceToMode, dimensionsForMode } from '../src/gallery/paramdims.js'

test('csvValues trims and drops blanks', () => {
  assert.deepEqual(csvValues('de, en ,, fr'), ['de', 'en', 'fr'])
  assert.deepEqual(csvValues(''), [])
})

test('dimsToRows renders values as a comma string', () => {
  assert.deepEqual(dimsToRows([{ param: 'lang', values: ['de', 'en'], label: 'Sprache' }]), [{ param: 'lang', values: 'de, en', label: 'Sprache' }])
  assert.deepEqual(dimsToRows(null), [])
})

test('rowsToDims round-trips and drops incomplete rows', () => {
  const rows = [
    { param: 'lang', values: 'de, en', label: 'Sprache' },
    { param: 'view', values: 'grid', label: '' }, // no label → omitted key
    { param: '', values: 'x', label: '' }, // no param → dropped
    { param: 'empty', values: '  ', label: '' }, // no values → dropped
  ]
  assert.deepEqual(rowsToDims(rows), [
    { param: 'lang', values: ['de', 'en'], label: 'Sprache' },
    { param: 'view', values: ['grid'] },
  ])
})

test('dimsToRows ∘ rowsToDims is stable', () => {
  const dims = [{ param: 'lang', values: ['de', 'en'], label: 'Sprache' }]
  assert.deepEqual(rowsToDims(dimsToRows(dims)), dims)
})

test('sourceToMode maps read source to editor mode', () => {
  assert.equal(sourceToMode('override'), 'custom')
  assert.equal(sourceToMode('off'), 'off')
  assert.equal(sourceToMode('preset'), 'auto')
  assert.equal(sourceToMode('unset'), 'auto')
  assert.equal(sourceToMode(undefined), 'auto')
})

test('dimensionsForMode builds the write payload', () => {
  assert.equal(dimensionsForMode('auto', [{ param: 'lang', values: 'de' }]), null) // automatic → clear
  assert.deepEqual(dimensionsForMode('off', [{ param: 'lang', values: 'de' }]), []) // explicit off
  assert.deepEqual(dimensionsForMode('custom', [{ param: 'lang', values: 'de, en', label: '' }]), [{ param: 'lang', values: ['de', 'en'] }])
})
