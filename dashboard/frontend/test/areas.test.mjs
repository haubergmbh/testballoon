import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AREA_ICONS, areaOf } from '../src/areas.js'

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
const value = (name) => css.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))[1]
const light = (hex) =>
  [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0)
const mix = (a, b, part) =>
  '#' +
  [1, 3, 5]
    .map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * part + parseInt(b.slice(i, i + 2), 16) * (1 - part)))
    .map((c) => c.toString(16).padStart(2, '0'))
    .join('')
const contrast = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05)

test('suites, test kinds and pages belong to their area', () => {
  assert.deepEqual(['e2e', 'qa', 'compare-smoke'].map(areaOf), Array(3).fill('smoke'))
  assert.deepEqual(['performance', 'settings-load'].map(areaOf), ['load', 'load'])
  assert.deepEqual(['basecheck', 'a11y', 'monitoring-moodle'].map(areaOf), ['security', 'accessibility', 'monitoring'])
  assert.deepEqual(['', undefined, 'settings', 'ai', 'constructor'].map(areaOf), Array(5).fill(''))
})

test('every area has a colour of its own, and its drawing stands out from the page and from the tint of the area', () => {
  const colours = Object.keys(AREA_ICONS).map((a) => {
    const [, name, line] = css.match(new RegExp(`\\[data-area=['"]${a}['"]\\] \\{\\s+--area: var\\(--([a-z-]+)\\);(?:\\s+--area-line: var\\(--([a-z-]+)\\);)?`))
    const drawn = value(line || name)
    const tint = Number(css.match(/--area-tint: (\d+)%/)[1]) / 100
    for (const back of [value('tb-paper'), value('tb-surface'), mix(value(name), value('tb-surface'), tint)])
      assert.ok(contrast(drawn, back) >= 3, `${a} on ${back}`)
    return value(name)
  })
  assert.equal(new Set(colours).size, colours.length)
})
