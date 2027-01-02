import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAP_VIEW } from '../src/worldmap.js'
import { nameSpots, spread } from '../src/zonemap.js'
import { pointOf, ZONES } from '../src/zones.js'

const NOW = ZONES.filter((z) => z !== 'ash' && z !== 'sin')

test('every zone can be clicked: none covers another, and each stays near its place', () => {
  for (const k of [1, 1.8]) {
    const points = spread(NOW, k)
    assert.deepEqual(Object.keys(points), NOW)
    for (const a of NOW) {
      assert.ok(Math.hypot(points[a][0] - pointOf(a)[0], points[a][1] - pointOf(a)[1]) < 50 * k, a)
      for (const b of NOW) if (a < b) assert.ok(Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1]) > 26 * k, `${a} ${b}`)
    }
  }
})

test('names of the chosen zones do not cover each other and stay on the map', () => {
  const points = spread(NOW)
  const names = { nbg1: 'Nuremberg', fsn1: 'Falkenstein', spar: 'Paris' }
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
