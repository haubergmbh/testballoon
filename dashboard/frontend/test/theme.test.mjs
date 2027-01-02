import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { paint, resolve } from '../src/theme.js'

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
const values = (selector) => {
  const from = css.indexOf(selector + ' {')
  assert.ok(from >= 0, selector)
  return Object.fromEntries([...css.slice(from, css.indexOf('\n}', from)).matchAll(/--tb-([\w-]+): (#[0-9a-f]+);/g)].map(([, k, v]) => [k, v]))
}
const light = values(':root')
const dark = { ...light, ...values("[data-bs-theme='dark']") }
const high = values("[data-contrast='high']")
const VIEWS = {
  light: [light, 4.5],
  dark: [dark, 4.5],
  'light, high contrast': [{ ...light, ...high }, 7],
  'dark, high contrast': [{ ...dark, ...high, ...values("[data-bs-theme='dark'][data-contrast='high']") }, 7],
}

function luminance(hex) {
  const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1)
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

test('text is readable in every appearance (WCAG AA, AAA in high contrast)', () => {
  const pairs = ['ink/paper', 'ink/surface', 'muted/paper', 'muted/surface', 'muted/tint', 'primary/paper', 'primary/surface', 'on-primary/primary']
  pairs.push(
    'on-primary/primary-hover',
    'passed-text/passed-bg',
    'failed-text/failed-bg',
    'warn-text/warn-bg',
    'neutral-text/tint',
    'ink/tint',
    'ink/run',
    'passed-text/paper',
    'failed-text/paper',
  )
  for (const [view, [colours, least]] of Object.entries(VIEWS))
    for (const pair of pairs) {
      const [a, b] = pair.split('/')
      const has = contrast(colours[a], colours[b])
      assert.ok(has >= least, `${view}: ${pair} ${has.toFixed(2)}`)
    }
})

test('the marks of the charts stand out in the dark and in high contrast', () => {
  const marks = ['scale-ok', 'scale-warn', 'scale-down', 'zone-1', 'zone-2', 'zone-3']
  for (const [view, [colours]] of Object.entries(VIEWS).slice(1))
    for (const mark of marks) assert.ok(contrast(colours[mark], colours.surface) >= 3, `${view}: ${mark}`)
})

test('the drawing of an area stands out from the page, the card and its tint', () => {
  const part = Number(css.match(/--area-tint: (\d+)%/)[1]) / 100
  const long = (hex) => (hex.length === 4 ? '#' + [...hex.slice(1)].map((c) => c + c).join('') : hex)
  const channel = (hex, i) => parseInt(long(hex).slice(i, i + 2), 16)
  const mix = (a, b) =>
    '#' +
    [1, 3, 5]
      .map((i) =>
        Math.round(channel(a, i) * part + channel(b, i) * (1 - part))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  for (const [view, [colours]] of Object.entries(VIEWS))
    for (const area of ['qa', 'load', 'security', 'accessibility', 'seo', 'monitoring']) {
      const fill = colours['area-' + area]
      const line = colours[`area-${area}-line`] || fill
      for (const behind of [colours.paper, colours.surface, mix(fill, colours.surface)])
        assert.ok(contrast(line, behind) >= 3, `${view}: ${area} on ${behind} ${contrast(line, behind).toFixed(2)}`)
    }
})

test('the edge of a field stands out on the card and on the page', () => {
  for (const view of ['light', 'dark'])
    for (const behind of ['surface', 'paper']) assert.ok(contrast(VIEWS[view][0].field, VIEWS[view][0][behind]) >= 3, `${view}: ${behind}`)
})

test('the choice goes before the system', () => {
  const system = { dark: true, contrast: true }
  assert.deepEqual(resolve('', '', system), { theme: 'dark', high: true })
  assert.deepEqual(resolve('auto', '', { dark: false, contrast: false }), { theme: 'light', high: false })
  assert.deepEqual(resolve('light', 'normal', system), { theme: 'light', high: false })
  assert.deepEqual(resolve('dark', 'high', { dark: false, contrast: false }), { theme: 'dark', high: true })
  assert.equal(resolve('pink', '', system).theme, 'dark')
})

test('charts get real colours, functions and dates stay', () => {
  const formatter = () => ''
  const day = new Date(0)
  const out = paint({ a: ['var(--tb-ink)', 1], b: { formatter, day, c: '#fff' } }, (name) => name + '!')
  assert.deepEqual(out, { a: ['--tb-ink!', 1], b: { formatter, day, c: '#fff' } })
})

test('the script before the first paint decides like the app', () => {
  const early = readFileSync(new URL('../src/early.js', import.meta.url), 'utf8')
  for (const theme of ['', 'auto', 'light', 'dark', 'pink'])
    for (const contrast of ['', 'high', 'normal'])
      for (const system of [
        { dark: false, contrast: false },
        { dark: true, contrast: false },
        { dark: false, contrast: true },
      ]) {
        const stored = { 'sqa.theme': theme, 'sqa.contrast': contrast }
        const dataset = {}
        const window = {
          localStorage: { getItem: (key) => stored[key] || null },
          matchMedia: (query) => ({ matches: query.includes('dark') ? system.dark : system.contrast }),
        }
        runInNewContext(early, { window, document: { documentElement: { dataset } } })
        const shown = resolve(theme, contrast, system)
        assert.deepEqual({ theme: dataset.bsTheme, high: dataset.contrast === 'high' }, shown, JSON.stringify([stored, system]))
      }
})
