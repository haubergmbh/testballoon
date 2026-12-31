import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shotDevice, baseUrlOf, variantValueOf, collapseShots } from '../src/gallery/variants.js'

const LANG = [{ param: 'lang', values: ['en', 'de'], label: 'Sprache' }]

test('baseUrlOf strips only listed dimension values', () => {
  assert.equal(baseUrlOf('https://x.test/page?lang=de', LANG), 'https://x.test/page')
  assert.equal(baseUrlOf('https://x.test/page?lang=en&id=5', LANG), 'https://x.test/page?id=5')
  // unlisted value (fr) stays → remains its own page
  assert.equal(baseUrlOf('https://x.test/page?lang=fr', LANG), 'https://x.test/page?lang=fr')
  // no dims → untouched
  assert.equal(baseUrlOf('https://x.test/page?lang=de', []), 'https://x.test/page?lang=de')
})

test('variantValueOf returns the listed value, else Standard', () => {
  assert.equal(variantValueOf('https://x.test/p?lang=de', LANG), 'de')
  assert.equal(variantValueOf('https://x.test/p', LANG), '') // Standard
  assert.equal(variantValueOf('https://x.test/p?lang=fr', LANG), '') // unlisted ≠ a variant
})

test('shotDevice reads meta then group_key prefix then desktop', () => {
  assert.equal(shotDevice({ meta: { device: 'iphone' } }), 'iphone')
  assert.equal(shotDevice({ group_key: 'pixel|https://x.test/' }), 'pixel')
  assert.equal(shotDevice({ group_key: 'https://x.test/' }), 'desktop')
})

test('collapseShots with no dims = one tile per shot', () => {
  const shots = [
    { id: 1, page_url: 'https://x.test/a' },
    { id: 2, page_url: 'https://x.test/b' },
  ]
  const out = collapseShots(shots, [])
  assert.equal(out.length, 2)
  assert.deepEqual(
    out.map((t) => t.shot.id),
    [1, 2],
  )
  assert.ok(out.every((t) => t.variants.length === 0))
})

test('collapseShots groups ?lang variants of one page into a single tile', () => {
  const shots = [
    { id: 1, page_url: 'https://x.test/home' },
    { id: 2, page_url: 'https://x.test/home?lang=de' },
    { id: 3, page_url: 'https://x.test/home?lang=en' },
    { id: 9, page_url: 'https://x.test/other' },
  ]
  const out = collapseShots(shots, LANG)
  assert.equal(out.length, 2) // home (collapsed) + other
  const home = out.find((t) => t.variants.length)
  assert.equal(home.variants.length, 3)
  // Standard first, then alphabetical
  assert.deepEqual(
    home.variants.map((v) => v.value),
    ['', 'de', 'en'],
  )
  // default chosen = first = Standard (the no-lang shot)
  assert.equal(home.shot.id, 1)
})

test('collapseShots honours variantSel to swap the shown shot', () => {
  const shots = [
    { id: 1, page_url: 'https://x.test/home' },
    { id: 2, page_url: 'https://x.test/home?lang=de' },
  ]
  const [grp] = collapseShots(shots, LANG)
  const out = collapseShots(shots, LANG, { [grp.groupKey]: 'de' })
  assert.equal(out[0].shot.id, 2) // now showing the de variant
})

test('collapseShots keeps devices separate and unlisted values distinct', () => {
  const shots = [
    { id: 1, page_url: 'https://x.test/home', group_key: 'https://x.test/home' },
    { id: 2, page_url: 'https://x.test/home?lang=de', group_key: 'https://x.test/home?lang=de' },
    { id: 3, page_url: 'https://x.test/home?lang=de', group_key: 'iphone|https://x.test/home?lang=de', meta: { device: 'iphone' } },
    { id: 4, page_url: 'https://x.test/home?lang=fr' }, // unlisted → own tile
  ]
  const out = collapseShots(shots, LANG)
  // desktop home{std,de} collapse to 1; iphone home/de alone = 1; fr alone = 1 → 3 tiles
  assert.equal(out.length, 3)
})
