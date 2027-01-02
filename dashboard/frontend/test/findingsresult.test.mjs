// Result model of accessibility and security.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { a11yResult, groupFindings, securityResult } from '../src/findingsresult.js'
import { A11Y_FINDINGS, SECURITY_FINDINGS } from '../src/knownfindings.js'
import { DICT } from '../src/i18n.js'
import { RESULT_SECTIONS, findingTitle } from '../src/resultsections.js'
import { loadResult, qaResult, siteLight } from '../src/runresult.js'
import { tileOf } from '../src/areatile.js'
import { comparableRuns } from '../src/comparable.js'

let id = 0
const f = (severity, name, over = {}) => ({
  id: ++id,
  tool: 'axe',
  severity,
  name,
  url: 'https://x.example/',
  reference: 'wcag412',
  detail: '',
  hidden: false,
  ...over,
})
const run = (over = {}) => ({ run_uuid: 'a', passed: 1, failed: 0, kpis: { severity_counts: {} }, ...over })

test('state: high or critical means act now, medium could be better, low does not count', () => {
  assert.equal(a11yResult(run(), []).state, 'ok')
  assert.equal(a11yResult(run(), [f('low', 'x'), f('info', 'y')]).state, 'ok')
  assert.equal(a11yResult(run(), [f('medium', 'x')]).state, 'warn')
  for (const s of ['critical', 'high']) assert.equal(a11yResult(run(), [f('low', 'y'), f(s, 'x')]).state, 'down')
  assert.equal(a11yResult(run(), [f('high', 'x', { hidden: true })]).state, 'ok', 'a hidden finding is accepted')
})

test('no usable result is unknown, never good', () => {
  assert.equal(a11yResult(run({ kpis: null }), []).state, 'unknown')
  assert.equal(a11yResult(run({ passed: 0 }), []).state, 'unknown')
  assert.equal(a11yResult(run(), null).state, 'unknown', 'findings could not be loaded')
  assert.equal(securityResult(run(), [f('high', 'Page could not be audited', { reference: 'error:HTTP_500' })]).headline, 'res.h.error')
})

test('an incomplete scan is not good, but real holes still win', () => {
  const gap = f('info', 'Scan incomplete: ZAP did not run', { tool: 'zap', reference: 'scan-incomplete' })
  assert.deepEqual([securityResult(run(), [gap]).state, securityResult(run(), [gap]).headline], ['unknown', 'sec.h.incomplete'])
  assert.equal(securityResult(run(), [gap, f('high', 'x')]).state, 'down')
})

test('grouping: one cause on many pages is one item with the worst severity', () => {
  const name = 'Buttons must have discernible text'
  const pages = Array.from({ length: 7 }, (_, i) =>
    f(i ? 'medium' : 'critical', name, { url: 'https://x.example/' + i, detail: `Ensure (2 element(s): .a${i} | .b)` }),
  )
  const [item, ...rest] = groupFindings([f('high', 'Something new'), ...pages], A11Y_FINDINGS)
  assert.equal(rest.length, 1)
  assert.deepEqual([item.severity, item.ids.length, item.pages.length, item.morePages, item.places.length], ['critical', 7, 5, 2, 3])
  assert.equal(rest[0].text, null, 'a finding without our text keeps its own name')
})

test('security names of all three tools find their text', () => {
  const title = (name, reference = '') => DICT[`finding.${groupFindings([f('medium', name, { reference })], SECURITY_FINDINGS)[0].text?.id}.title`]?.en
  assert.equal(title('Content Security Policy (CSP) Header Not Set'), title('Content-Security-Policy missing'))
  assert.equal(title('Cookie sid without Secure'), title('Cookie No HttpOnly Flag'))
  assert.equal(title('Git Config File', 'git-config'), 'Internal files are publicly accessible')
  assert.equal(title('X-Content-Type-Options Header Missing'), title('X-Content-Type-Options nosniff missing'))
})

test('missing protective headers are named, once each and all of them', () => {
  const nuclei = (header) =>
    f('info', 'HTTP Missing Security Headers', { tool: 'nuclei', reference: 'http-missing-security-headers', detail: `Text.\nMatch: ${header}` })
  const [item] = groupFindings(
    [
      f('low', 'Referrer-Policy missing', { tool: 'basecheck' }),
      f('low', 'Permissions Policy Header Not Set', { tool: 'zap' }),
      ...['permissions-policy', 'referrer-policy', 'cross-origin-opener-policy', 'x-permitted-cross-domain-policies', 'missing-content-type'].map(nuclei),
    ],
    SECURITY_FINDINGS,
  )
  assert.deepEqual(item.places, ['Cross-Origin-Opener-Policy', 'Permissions-Policy', 'Referrer-Policy', 'X-Permitted-Cross-Domain-Policies'])
  const issuer = groupFindings([f('info', 'Detect SSL Certificate Issuer', { reference: 'ssl-issuer' })], SECURITY_FINDINGS)[0]
  assert.equal(issuer.text.id, 'certificate-and-encryption-details')
})

test('axe rules of WCAG A and AA have a plain text', () => {
  for (const name of [
    'Inline text spacing must be adjustable with custom stylesheets',
    'Form field must not have multiple label elements',
    'Elements must have their visible text as part of their accessible name',
    'CSS Media queries must not lock display orientation',
    'Styled <p> elements must not be used as headings',
  ]) {
    assert.ok(groupFindings([f('medium', name)], A11Y_FINDINGS)[0].text, name)
  }
})

test('texts are complete, and every section builds a view with them', () => {
  for (const e of [...A11Y_FINDINGS, ...SECURITY_FINDINGS]) {
    for (const part of ['title', 'why', 'todo']) assert.ok(DICT[`finding.${e.id}.${part}`], `${e.id}.${part}`)
    for (const n of e.names) assert.equal(n, n.toLowerCase())
  }
  const t = (key) => {
    assert.ok(DICT[key] && DICT[key].de && DICT[key].en, 'missing text ' + key)
    return DICT[key].en
  }
  const tools = { t, lang: 'en', number: String }
  const kpis = { severity_counts: {}, scores: { performance: 10, seo: 95, 'best-practices': 95 }, cwv: { lcp_ms: 1 } }
  for (const [name, s] of Object.entries(RESULT_SECTIONS)) {
    for (const key of [s.question, s.better, s.worse, s.same, s.historyHint].filter(Boolean)) t(key)
    for (const findings of [
      [],
      [f('low', 'a')],
      [f('medium', 'a')],
      [f('high', 'a')],
      [f('high', 'a', { reference: 'error:X' })],
      ...(name === 'security' ? [[f('info', 'a', { reference: 'scan-incomplete' })]] : []),
      [f('low', 'a', { reference: 'audit:is-crawlable' })],
      null,
    ]) {
      const v = s.view(run({ kpis }), findings, tools)
      assert.ok(v.state && v.headline && v.lab, name)
    }
  }
})

test('markup of a tool description is shown as text only', () => {
  const v = RESULT_SECTIONS.security.view(run(), [f('medium', 'New alert', { detail: '<p>One</p><p>Two <b>x</b></p>' })], {
    t: (k) => k,
    lang: 'en',
    number: String,
  })
  assert.equal(v.items[0].rows.find(([k]) => k === 'res.original')[1], 'One Two x')
})

test('load: the light follows the limit of the run and never says good without values', () => {
  const load = (kpis) => {
    const r = loadResult({ kpis })
    return [r.state, r.headline]
  }
  assert.deepEqual(load({ samples: 100, error_pct: 0.5, avg_ms: 200, rps: 9 }), ['ok', 'load.h.ok'])
  assert.deepEqual(load({ samples: 100, error_pct: 3, avg_ms: 200 }), ['warn', 'load.h.errors.warn'])
  assert.deepEqual(load({ samples: 100, error_pct: 8, avg_ms: 200, max_error_pct: 10 }), ['warn', 'load.h.errors.warn'])
  assert.deepEqual(load({ samples: 100, error_pct: 0.5, avg_ms: 200, max_error_pct: 0 }), ['down', 'load.h.errors.down'])
  assert.deepEqual(load({ samples: 100, error_pct: 0, avg_ms: 1400 }), ['warn', 'load.h.response.warn'])
  // Good values of a handful of requests prove nothing; bad ones still count.
  assert.deepEqual(load({ samples: 2, error_pct: 0, avg_ms: 200, rps: 0.1 }), ['unknown', 'load.h.few'])
  assert.deepEqual(load({ samples: 19, error_pct: 0, avg_ms: 1400 }), ['unknown', 'load.h.few'])
  assert.deepEqual(load({ samples: 20, error_pct: 0, avg_ms: 200 }), ['ok', 'load.h.ok'])
  assert.deepEqual(load({ samples: 2, error_pct: 50, avg_ms: 200 }), ['down', 'load.h.errors.down'])
  assert.deepEqual(load({ samples: 0 }), ['down', 'load.h.noAnswer'])
  assert.deepEqual(load(undefined), ['unknown', 'res.h.unknown'])
})

test('QA: failed, flaky, passed; a failed run is never good', () => {
  const qa = (r) => qaResult(r).state
  assert.equal(qa({ passed: 3, failed: 0, status: 'passed', kpis: { flaky: 0 } }), 'ok')
  assert.equal(qa({ passed: 3, failed: 0, status: 'passed', kpis: { flaky: 1 } }), 'warn')
  assert.equal(qa({ passed: 3, failed: 1, status: 'failed', kpis: null }), 'down')
  assert.equal(qa({ passed: 3, failed: 0, status: 'failed', kpis: null }), 'down')
  assert.equal(qa({ passed: 0, failed: 0, status: 'failed' }), 'unknown')
})

test('QA: errors on the pages keep a passed run from looking clean', () => {
  const done = { passed: 5, failed: 0, status: 'passed', kpis: { flaky: 0 } }
  const e = (tool, severity, name, more) => ({ id: name, tool, severity, name, url: 'https://x/' + name, detail: 'd\nstack', ...more })
  const found = [
    e('console', 'low', 'Console error'),
    e('network', 'medium', '[iphone] HTTP 404'),
    e('network', 'high', 'HTTP 500'),
    e('network', 'high', 'HTTP 503'),
  ]
  const t = (key) => (assert.ok(DICT[key], key), key)
  const view = RESULT_SECTIONS.qa.view(done, found, { t })
  assert.deepEqual([view.state, view.headline], ['warn', 'qa.h.errors'])
  assert.deepEqual(
    view.items.map((i) => [i.title, i.state, i.hideIds.length]),
    [
      ['qa.e.server', 'warn', 2],
      ['qa.e.missing', 'warn', 1],
      ['qa.e.console', 'info', 1],
    ],
  )
  assert.equal(view.parts.find((p) => p.key === 'errors').value, 2)
  const quiet = [
    e('console', 'low', 'Console error'),
    e('console', 'info', 'Console warning'),
    e('console', 'medium', 'Uncaught JS error · third-party'),
    { ...found[2], hidden: true },
  ]
  assert.deepEqual([RESULT_SECTIONS.qa.view(done, quiet, { t }).state, RESULT_SECTIONS.qa.view(done, quiet, { t }).items.length], ['ok', 3])
  assert.equal(tileOf('qa', { ...done, kpis: {} }, RESULT_SECTIONS.qa.view({ ...done, kpis: {} }, found, { t }), (k) => k).value, 5) // no number of flaky tests
  assert.equal(qaResult({ ...done, failed: 1 }, found).state, 'down')
  assert.equal(qaResult({ ...done, kpis: { flaky: 1 } }, found).headline, 'qa.h.errors')
  assert.equal(qaResult({ ...done, kpis: { flaky: 1 } }, []).headline, 'qa.h.warn')
})

test('QA: following links names the pages that did not open, also in older runs', () => {
  const done = { passed: 40, failed: 0, status: 'passed', kpis: {} }
  const broken = (n, severity = 'medium') => ({
    id: n,
    tool: 'playwright',
    severity,
    name: severity === 'high' ? 'Page answers with 500' : 'Page answers with 404',
    url: `https://x/p${n}`,
    reference: 'https://x/forum',
    detail: 'Linked from https://x/forum',
  })
  const t = (key) => (assert.ok(DICT[key], key), key)
  const view = RESULT_SECTIONS.qa.view(done, [broken(1), broken(2)], { t })
  assert.deepEqual([view.state, view.headline], ['warn', 'qa.h.links'])
  assert.deepEqual(
    view.items.map((i) => [i.title, i.state, i.hideIds]),
    [['qa.e.link', 'warn', [1, 2]]],
  )
  const rows = Object.fromEntries(view.items[0].rows)
  assert.deepEqual(
    [rows['res.where'], rows['qa.linkedFrom'], rows['res.tech']],
    [['https://x/p1', 'https://x/p2'], ['https://x/forum'], ['Page answers with 404']],
  )
  const down = RESULT_SECTIONS.qa.view({ ...done, failed: 1, status: 'failed' }, [broken(1), broken(3, 'high')], { t })
  assert.deepEqual([down.state, down.items.map((i) => i.state)], ['down', ['down', 'warn']])
})

test('load views have complete texts; history keeps to the same load', () => {
  const t = (key) => {
    assert.ok(DICT[key] || key.startsWith('load.limit') || key === 'load.noAnswer', key)
    return key
  }
  for (const kpis of [
    { samples: 0 },
    { samples: 9, error_pct: 9, avg_ms: 9000, rps: 1 },
    { samples: 9, error_pct: 2, avg_ms: 2000, params: { threads: 5, duration: 9 } },
    null,
  ]) {
    assert.ok(RESULT_SECTIONS.load.view({ kpis }, [], { t, number: String }).headline)
  }
  assert.ok(RESULT_SECTIONS.qa.view({ passed: 1, failed: 1, kpis: { flaky: 1 } }, [f('high', 'Test failed: Order')], { t }).items[0].title === 'Order')
  const r = (run_uuid, threads, created_at) => ({ run_uuid, target: 'x', suite: 'load', created_at, kpis: { params: { threads } } })
  const rows = [r('a', 50, '3'), r('b', 100, '2'), r('c', 50, '1')]
  assert.deepEqual(
    comparableRuns(rows, rows[0]).map((x) => x.run_uuid),
    ['a', 'c'],
  )
})

test('the risk index always lies in the third of its light', () => {
  const at = (...sev) =>
    securityResult(
      run(),
      sev.map((s, i) => f(s, 'Alert ' + i, { id: i })),
    )
  assert.deepEqual([at().state, at().risk], ['ok', 0])
  assert.deepEqual([at('low').risk, at('medium').risk, at('high').risk, at('critical').risk], [1, 34, 67, 76])
  assert.equal(at(...Array(60).fill('low')).risk, 33)
  assert.equal(at(...Array(60).fill('medium')).risk, 66)
  assert.equal(at(...Array(60).fill('critical')).risk, 100)
  assert.deepEqual(at('high', 'low', 'info').causes, { critical: 0, high: 1, medium: 0, low: 1, info: 1 })
  assert.equal(securityResult(run(), null).risk, undefined)
})

test('hidden findings carry the name of the result page', () => {
  const de = (key) => DICT[key].de
  assert.equal(findingTitle('smoke', f('high', 'Test failed: Order')), 'Order')
  assert.equal(findingTitle('lighthouse', { name: 'x', reference: 'audit:meta-description' }, de), 'Beschreibung für die Suche fehlt')
  assert.equal(findingTitle('lighthouse', { name: 'New audit', reference: 'audit:constructor' }, de), 'New audit')
  assert.equal(findingTitle('security', { name: 'Unknown alert', reference: '1' }, de), 'Unknown alert')
  const view = RESULT_SECTIONS.security.view(run(), [f('high', 'Same', { id: 1 }), f('high', 'Same', { id: 2 })], { t: (k) => k, lang: 'de', number: String })
  assert.deepEqual(view.items[0].hideIds, [1, 2])
})

test('load test: the light of a place says what is wrong with the site', () => {
  const key = (avg_ms, error_pct) => siteLight({ avg_ms, error_pct }).key
  assert.deepEqual(
    [key(800, 0), key(1800, 0), key(3100, 2), key(1800, 2), key(200, 6), key(null, null)],
    ['live.site.ok', 'live.site.slow.warn', 'live.site.slow.down', 'live.site.errors.warn', 'live.site.errors.down', 'live.site.unknown'],
  )
})

test('what Nuclei merely recognised is explained, not shown under its English name', () => {
  const found = ['tls-version', 'ssl-dns-names', 'tech-detect', 'robots-txt'].map((reference) =>
    f('info', reference + ' - Detect', { tool: 'nuclei', reference }),
  )
  const { items, state } = securityResult(run(), found)
  assert.deepEqual(
    items.map((i) => i.text?.id),
    ['certificate-and-encryption-details', 'technology-can-be-recognised', 'files-for-search-engines'],
  )
  assert.equal(state, 'ok')
})
