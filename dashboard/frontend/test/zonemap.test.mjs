import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EUROPE } from '../src/europemap.js'
import { MAP_VIEW } from '../src/worldmap.js'
import { inEurope, nameSpots, onMap, spread } from '../src/zonemap.js'
import { DICT } from '../src/i18n.js'
import { countryName, learnZones, pointOf, zoneFits, ZONES } from '../src/zones.js'

// Scaleway is not offered at the moment, ash and sin only belong to earlier runs.
const NOW = ZONES.filter((z) => !['ash', 'sin', 'spar', 'sams', 'swaw'].includes(z))

test('every zone can be clicked: none covers another, and each stays near its place', () => {
  const away = NOW.filter((z) => !inEurope(z))
  for (const k of [1, 1.8]) {
    const points = spread(away, k)
    assert.deepEqual(Object.keys(points), away)
    for (const a of away) {
      assert.ok(Math.hypot(points[a][0] - pointOf(a)[0], points[a][1] - pointOf(a)[1]) < 30 * k, a)
      for (const b of away) if (a < b) assert.ok(Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1]) > 26 * k, `${a} ${b}`)
    }
  }
})

test('on the world map the chosen zones of Europe stay in their region, the others are small dots', () => {
  for (const chosen of [['nbg1'], ['nbg1', 'afra'], ['nbg1', 'fsn1', 'afra'], ['hel1', 'asto', 'amil']]) {
    const { small, marks } = onMap(NOW, chosen, false)
    assert.deepEqual([...small, ...marks].sort(), [...NOW].sort())
    assert.deepEqual(marks.filter((z) => inEurope(z)).sort(), [...chosen].sort())
    const points = spread(marks, 1.8)
    for (const z of chosen) assert.ok(Math.hypot(points[z][0] - pointOf(z)[0], points[z][1] - pointOf(z)[1]) < 20, `${chosen} ${z}`)
  }
  assert.deepEqual(onMap(NOW, ['nbg1'], true), { small: [], marks: NOW.filter((z) => inEurope(z)) })
})

test('names of the chosen zones do not cover each other and stay on the map', () => {
  const points = spread(NOW)
  const names = { nbg1: 'Nuremberg', fsn1: 'Falkenstein', apar: 'Paris' }
  const spots = nameSpots(points, names)
  const boxes = Object.entries(spots).map(([z, [dx, dy, anchor]]) => {
    const width = names[z].length * 12.5
    const left = points[z][0] + dx - (anchor === 'middle' ? width / 2 : anchor === 'end' ? width : 0)
    return [left, points[z][1] + dy - 20, left + width, points[z][1] + dy + 6]
  })
  assert.equal(boxes.length, 3)
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => assert.ok(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1])))
  // No room on the right: the name moves to the left until it fits.
  const [[dx, , anchor]] = Object.values(nameSpots(spread(['asyd'], 1.8), { asyd: 'Sydney, a long name' }, 1.8))
  const half = (19 * 12.5 * 1.8) / 2
  assert.ok(anchor === 'middle' && pointOf('asyd')[0] + dx * 1.8 + half <= MAP_VIEW[0] + MAP_VIEW[2] + 0.01)
})

test('the map of Europe shows all of it, from Portugal to Finland and Italy', () => {
  learnZones([
    { zone: 'xlis', lat: 38.72, lon: -9.14, country: 'PT' },
    { zone: 'xhel', lat: 60.17, lon: 24.94, country: 'FI' },
    { zone: 'xpal', lat: 38.12, lon: 13.36, country: 'IT', provider: 'aws', names: { en: 'Palérmo' } },
  ])
  for (const z of ['xlis', 'xhel', 'xpal', 'nbg1', 'fsn1', 'hel1', 'afra', 'apar', 'amil', 'asto', 'spar', 'sams', 'swaw', 'bmad', 'bsto'])
    assert.ok(inEurope(z), z)
  for (const z of ['aiad', 'asin', 'asao', 'acpt', 'abom', 'atyo', 'nowhere']) assert.ok(!inEurope(z), z)
  const own = ['nbg1', 'fsn1', 'afra', 'bfra', 'spar', 'sams', 'swaw']
  for (const k of [1, 1.8]) {
    const points = spread(own, k, EUROPE)
    for (const a of own) for (const b of own) if (a < b) assert.ok(Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1]) > 26 * k, `${a} ${b}`)
  }
})

test('the search finds a zone by place, country and provider, without accents', () => {
  const t = (key) => key
  assert.equal(countryName('xpal'), 'Italy')
  assert.equal(countryName('nowhere'), '')
  for (const q of ['', 'palermo', 'ITALY', 'aws ital']) assert.ok(zoneFits(t, 'xpal', q), q)
  assert.ok(!zoneFits(t, 'xpal', 'finland'))
  learnZones([{ zone: 'xlon', lat: 51.5, lon: -0.12, country: 'GB', provider: 'aws', names: { en: 'London' } }])
  for (const lang of ['de', 'en']) {
    const words = (key) => DICT[key]?.[lang] || key
    for (const q of ['uk', 'London uk', lang === 'de' ? 'Großbritannien' : 'great britain']) assert.ok(zoneFits(words, 'xlon', q), q)
    assert.ok(!zoneFits(words, 'xpal', 'uk'))
  }
})
