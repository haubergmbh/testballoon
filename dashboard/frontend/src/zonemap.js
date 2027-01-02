// Where the zones and their names stand on the map of the start dialog. No React, unit-tested in test/zonemap.test.mjs.
import { EUROPE } from './europemap.js'
import { WORLD } from './worldmap.js'
import { pointOf } from './zones.js'

// Is the zone on the map of Europe?
export function inEurope(zone) {
  const [x, y] = pointOf(zone, EUROPE) || []
  const [left, top, width, height] = EUROPE.view
  return x > left && x < left + width && y > top && y < top + height
}

const NEAR = 29 // map units between two zones, so that each can be clicked
const CLOSE = 14 // in Europe on the world map: marks may overlap a little, otherwise they end up in another country
const ROUNDS = 80

// On the world map the zones of Europe are too close together to be clicked: those not chosen are only small dots there.
export function onMap(zones, chosen, europe) {
  const small = europe ? [] : zones.filter((z) => inEurope(z) && !chosen.includes(z))
  return { small, marks: zones.filter((z) => (europe ? inEurope(z) : !small.includes(z))) }
}

// { zone: [x, y] }: zones that lie too close together are pushed apart, two in the same city too. k: how much larger the marks are.
export function spread(zones, k = 1, map = WORLD) {
  const at = zones.map((zone) => ({ zone, p: pointOf(zone, map) })).filter((z) => z.p)
  for (let round = 0; round < ROUNDS; round++)
    at.forEach((a, i) =>
      at.slice(i + 1).forEach((b) => {
        const way = [b.p[0] - a.p[0], b.p[1] - a.p[1]]
        const far = Math.hypot(...way)
        const near = k * (map === WORLD && inEurope(a.zone) && inEurope(b.zone) ? CLOSE : NEAR)
        if (far >= near) return
        const [dx, dy] = far < 0.1 ? [0.6, 0.8] : way.map((v) => v / far)
        const push = (near - far) / 2
        a.p = [a.p[0] - dx * push, a.p[1] - dy * push]
        b.p = [b.p[0] + dx * push, b.p[1] + dy * push]
      }),
    )
  return Object.fromEntries(at.map(({ zone, p }) => [zone, p]))
}

// Below, above, right, left: [x, y, anchor] from the zone.
const SPOTS = [
  [0, 56, 'middle'],
  [0, -38, 'middle'],
  [40, 8, 'start'],
  [-40, 8, 'end'],
]
const CHAR = 12.5
const box = ([x, y], [dx, dy, anchor], length, k) => {
  const width = length * CHAR * k
  const left = x + dx * k - (anchor === 'middle' ? width / 2 : anchor === 'end' ? width : 0)
  return [left, y + (dy - 20) * k, left + width, y + (dy + 6) * k]
}
const overlap = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))

// { zone: [x, y, anchor] }, x and y before the scale k: the place of each name that covers the least of other zones and names. names: { zone: text } of the chosen ones.
export function nameSpots(points, names, k = 1, map = WORLD) {
  const [x0, y0, width, height] = map.view
  const dots = Object.entries(points).map(([zone, [x, y]]) => [zone, [x - 14 * k, y - 14 * k, x + 14 * k, y + 14 * k]])
  const taken = []
  const out = {}
  for (const [zone, name] of Object.entries(names)) {
    if (!points[zone]) continue
    const tries = SPOTS.map(([dx, dy, anchor]) => {
      // Above and below, the name moves sideways as far as it needs to stay on the map.
      const [left, , right] = box(points[zone], [dx, dy, anchor], name.length, k)
      const shift = anchor === 'middle' ? Math.max(0, x0 - left) - Math.max(0, right - x0 - width) : 0
      const spot = [dx + shift / k, dy, anchor]
      const b = box(points[zone], spot, name.length, k)
      const size = (b[2] - b[0]) * (b[3] - b[1])
      const outside = size - overlap(b, [x0, y0, x0 + width, y0 + height])
      // A chosen zone that is covered is worse than one that is not.
      const covered = dots.reduce((n, [z, d]) => n + (z === zone ? 0 : overlap(b, d) * (names[z] ? 3 : 1)), 0)
      return { spot, b, bad: Math.round(outside * 5 + covered + taken.reduce((n, other) => n + overlap(b, other) * 3, 0)) }
    })
    const best = tries.reduce((a, b) => (b.bad < a.bad ? b : a))
    taken.push(best.b)
    out[zone] = best.spot
  }
  return out
}
