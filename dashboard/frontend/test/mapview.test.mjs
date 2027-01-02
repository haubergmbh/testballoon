import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EUROPE } from '../src/europemap.js'
import { MOST, moved, onView, viewBox, whole, zoomed } from '../src/mapview.js'
import { WORLD } from '../src/worldmap.js'

const near = (a, b, by = 1e-6) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < by, `${a} ${b}`))

test('zooming keeps the point under the mouse and never shows more than the map', () => {
  for (const { view } of [WORLD, EUROPE]) {
    const [left, top, width, height] = view
    const all = whole(view)
    near(viewBox(view, all), view)
    const point = [left + width * 0.4, top + height * 0.6]
    const in2 = zoomed(view, all, 2, point)
    near([(point[0] - in2.x) / (width / 2), (point[1] - in2.y) / (height / 2)], [0.4, 0.6])
    near(viewBox(view, zoomed(view, in2, 0.01)), view)
    assert.equal(zoomed(view, all, 100).z, MOST)
    const edge = moved(view, in2, 1e6, -1e6)
    near([edge.x + width / 2, edge.y], [left + width, top])
    assert.deepEqual(moved(view, all, 50, 50), all) // the whole map has nowhere to go
  }
  assert.ok(onView(EUROPE.view, EUROPE.project(11, 49)) && !onView(EUROPE.view, EUROPE.project(139, 35)))
})

test('a click on the map of Europe is the place it shows', () => {
  for (const [lon, lat] of [
    [-9.1, 38.7],
    [14, 50],
    [24.9, 60.2],
  ]) {
    const p = EUROPE.unproject(...EUROPE.project(lon, lat))
    near([p.lon, p.lat], [lon, lat])
  }
})
