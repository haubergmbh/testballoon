// Section of a map that is shown: { z, x, y } = zoom and the upper left corner. No React, unit-tested in test/mapview.test.mjs.
export const MOST = 6
export const STEP = 1.6

export const whole = ([x, y]) => ({ z: 1, x, y })
export const viewBox = ([, , width, height], { z, x, y }) => [x, y, width / z, height / z]

const within = (v, low, size, part) => Math.min(Math.max(v, low), low + size - part)

// Moves the section by [dx, dy] map units; it never leaves the map.
export function moved([left, top, width, height], { z, x, y }, dx, dy) {
  return { z, x: within(x + dx, left, width, width / z), y: within(y + dy, top, height, height / z) }
}

// Zooms; the point [px, py] of the map stays where it is on the screen, as far as the edge allows.
export function zoomed(full, view, factor, [px, py] = [view.x + full[2] / view.z / 2, view.y + full[3] / view.z / 2]) {
  const z = Math.min(MOST, Math.max(1, view.z * factor))
  return moved(full, { z, x: px - ((px - view.x) * view.z) / z, y: py - ((py - view.y) * view.z) / z }, 0, 0)
}

// Is a point on the map?
export const onView = ([left, top, width, height], [x, y]) => x > left && x < left + width && y > top && y < top + height
