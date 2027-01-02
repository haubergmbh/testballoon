import test from 'node:test'
import assert from 'node:assert/strict'
import { diffCauses, diffChecks, overviewBars, responseLine } from '../src/viewspec/compareoverview.js'
import { FINDING_SUITES } from '../src/viewspec/capabilities.js'
import { DICT } from '../src/i18n.js'

const de = (key, vars = {}) => String(DICT[key]?.de ?? key).replace(/\{(\w+)\}/g, (_, k) => vars[k])
const audit = (id, url, severity = 'medium') => ({ tool: 'lighthouse', name: id + ' in English', reference: 'audit:' + id, url, severity })

test('the same cause on several pages is one entry with its plain name', () => {
  const a = [audit('meta-description', 'https://x/'), audit('meta-description', 'https://x/b'), audit('document-title', 'https://x/')]
  const b = [audit('meta-description', 'https://x/'), audit('image-alt', 'https://x/'), audit('image-alt', 'http://x?v=2')]
  const { added, fixed, recurring } = diffCauses('lighthouse', a, b, de)
  assert.deepEqual(
    [added, fixed, recurring].map((l) => l.map((c) => c.title)),
    [['Bilder ohne Beschreibung'], ['Seitentitel fehlt'], ['Beschreibung für die Suche fehlt']],
  )
  assert.equal(added[0].pages, 1) // the same page, written differently
  assert.deepEqual([recurring[0].pages, recurring[0].before], [1, 2])
})

test('own limits and pages without a result are named in the language of the dashboard', () => {
  const f = (reference) => ({ tool: 'lighthouse', name: 'English', reference, severity: 'high', url: 'https://x/' })
  const titles = diffCauses('lighthouse', [], [f('score:performance'), f('metric:lcp_ms'), f('error:HTTP_500')], de).added.map((c) => c.title)
  assert.equal(titles.length, 3)
  assert.ok(!titles.some((x) => x.includes('English') || /seo\.|res\./.test(x)), titles.join())
})

test('a comparison of the basic security check has findings', () => {
  assert.ok(FINDING_SUITES.has('basecheck'))
})

test('bars share one scale, a score uses the highest possible value', () => {
  const view = (raw, extra) => ({ parts: [{ key: 'p', label: 'P', raw, value: String(raw), state: 'ok', ...extra }] })
  assert.deepEqual([overviewBars(view(8), view(2))[0].a.width, overviewBars(view(8), view(2))[0].b.width], [100, 25])
  assert.equal(overviewBars(view(60, { max: 100 }), view(90, { max: 100 }))[0].a.width, 60)
  assert.equal(overviewBars(view(0), view(0))[0].a.width, 0)
  assert.deepEqual(overviewBars(view(1), { parts: [] }), [])
})

test('tests are matched by name: broken first, then fixed', () => {
  const run = { suite: 'custom' }
  const list = (...states) => states.map((state, i) => ({ name: 'T' + i, state }))
  const rows = diffChecks(run, run, list('failed', 'ok', 'failed', 'ok'), list('ok', 'failed', 'failed', 'ok'), de)
  assert.deepEqual(
    rows.map((r) => [r.title, r.change]),
    [
      ['T1', 'broken'],
      ['T0', 'fixed'],
      ['T2', 'failing'],
      ['T3', 'ok'],
    ],
  )
  assert.deepEqual(diffChecks(run, run, [{ name: 'old', state: 'ok' }], [{ name: 'new', state: 'ok' }], de), [])
})

test('the response time of all zones is weighted by their requests', () => {
  const s = (t, zone, requests, avg_ms) => ({ t, zone, requests, avg_ms, errors: 0, users: 1, span_ms: 2000 })
  assert.deepEqual(responseLine([s(2, 'a', 3, 100), s(2, 'b', 1, 500), s(4, 'a', 1, 50)]), [
    [2, 200],
    [4, 50],
  ])
  assert.deepEqual(responseLine([]), [])
})
