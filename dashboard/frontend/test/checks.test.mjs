// What a run checked and what came out.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkRows, checksOf, countStates, outcomeText, testedText, unopenedLinks } from '../src/checks.js'
import { comparableRuns } from '../src/comparable.js'
import { RESULT_SECTIONS } from '../src/resultsections.js'
import { DICT } from '../src/i18n.js'
import { pointsOf } from '../src/monitorstate.js'

const U = 'https://a.example/'
const OTHER = /^(light|sev|seo\.part|runs)\./
const t = (key, vars = {}) => {
  if (OTHER.test(key)) return key
  assert.ok(DICT[key], 'missing text ' + key)
  return DICT[key].de.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m)
}
const rows = (suite, stored, findings) => {
  const run = { suite, target: U }
  return checkRows(run, checksOf(run, stored, findings), t)
}

test('every test of a saved run is named, passed ones too, unknown states never read as passed', () => {
  const list = rows('custom', [
    { name: 'Login', state: 'ok' },
    { name: 'cert', state: 'failed', note: 'x' },
    { name: 'C', state: 'great' },
  ])
  assert.deepEqual(
    list.map((r) => [r.title, r.label, r.light]),
    [
      ['Login', 'Bestanden', 'ok'],
      ['cert', 'Fehlgeschlagen', 'down'],
      ['C', 'Nicht geprüft', 'unknown'],
    ],
  )
  assert.deepEqual(countStates(list), [
    ['failed', 'Fehlgeschlagen', 1],
    ['skipped', 'Nicht geprüft', 1],
    ['ok', 'Bestanden', 1],
  ])
  assert.equal(checksOf({ suite: 'custom' }, null, []), null, 'an old run claims nothing')
})

test('our own tests have plain titles; device and role only show where they differ', () => {
  const [a, b] = rows('smoke', [
    { name: 'target responds over HTTP', url: U, device: 'desktop', state: 'ok' },
    { name: '', url: U + 'x', device: 'mobile', role: 'guest', state: 'ok' },
  ])
  assert.deepEqual([a.title, a.sub], ['Die Startseite antwortet und zeigt Inhalt', 'a.example · Computer'])
  assert.deepEqual([b.title, b.sub], ['a.example/x', 'als Gast · Handy'])
})

test('a scan is judged by the findings that still count', () => {
  const f = (over) => ({ name: 'N', severity: 'high', url: U, tool: 'zap', hidden: false, ...over })
  const a11y = [{ url: U, state: 'ok', rules: 40 }]
  assert.deepEqual(
    rows('accessibility', a11y, [f()]).map((r) => [r.state, r.result]),
    [['failed', '1 Befund · 40 Regeln erfüllt']],
  )
  assert.equal(rows('accessibility', a11y, [f({ hidden: true })])[0].state, 'ok')
  assert.equal(rows('basecheck', [{ name: 'hsts', state: 'warn', finds: ['N'] }], [f({ severity: 'low' })])[0].state, 'warn')
  const scan = rows(
    'security',
    [
      { name: 'zap', state: 'ok' },
      { name: 'nuclei', state: 'skipped' },
    ],
    [f({ severity: 'medium' })],
  )
  assert.deepEqual(
    scan.map((r) => r.state),
    ['warn', 'skipped'],
    'a tool that did not run is not good',
  )
})

test('a scan counts causes, like the list of its findings', () => {
  const found = ['tls-version', 'ssl-dns-names', 'ssl-issuer', 'tech-detect'].map((reference) => ({
    name: reference,
    reference,
    severity: 'info',
    url: U,
    tool: 'nuclei',
  }))
  const [row] = rows('security', [{ name: 'nuclei', state: 'ok' }], [...found, found[0]])
  assert.equal(row.result, '2 Befunde')
})

test('one sentence says what was tested', () => {
  const text = (run, stored) => testedText(run, checksOf(run, stored, []), t)
  for (const suite of ['smoke', 'e2e', 'custom', 'scope', 'accessibility', 'basecheck', 'security'])
    assert.ok(text({ suite, target: U }, [{ name: 'zapActive', url: U, state: 'ok' }]), suite)
  const seo = { suite: 'lighthouse', target: U, kpis: { scores: { seo: 90 }, pages: [{ url: U + 'x', scores: { seo: 20 } }] } }
  assert.match(text(seo), /2 Seiten/)
  const crawl = { similar: 4, truncated: true }
  assert.match(
    text({ ...seo, kpis: { ...seo.kpis, crawl } }),
    /Technik\. 4 ähnlich aufgebaute Seiten wurden ausgelassen\. Die Website hat noch weitere Seiten$/,
  )
  assert.deepEqual(
    checkRows(seo, checksOf(seo, null, []), t).map((r) => [r.title, r.state]),
    [
      ['a.example/x', 'failed'],
      ['a.example', 'ok'],
    ],
    'the weakest first',
  )
  assert.ok(testedText({ suite: 'load', kpis: { params: { path: '/x', threads: 5, duration: 60 } } }, null, t))
  assert.equal(testedText({ suite: 'load', kpis: {} }, null, t), '')
})

test('links not checked: broken ones first, with the reason', () => {
  const left = (unopened) => unopenedLinks({ kpis: { crawl: { unopened } } }, t)
  assert.equal(unopenedLinks({ kpis: {} }, t), null)
  assert.equal(left({ closed: 0, error: 0, links: [] }), null)
  const r = left({
    closed: 1,
    error: 120,
    links: [
      { url: U + 'my', state: 'closed' },
      { url: U + 'gone', state: 'error', status: 404 },
      { url: U + 'x', state: 'error', status: 500 },
      { url: U + 'y', state: 'error' },
    ],
  })
  assert.deepEqual([r.total, r.label, r.rest], [121, 'nicht erreichbar: 120, nur mit Anmeldung: 1', 117])
  assert.deepEqual(
    r.list.map((l) => l.url + ' ' + l.why),
    [
      'a.example/gone Seite nicht gefunden',
      'a.example/x Fehler 500',
      'a.example/y Keine Antwort',
      'a.example/my Verlangt eine Anmeldung oder verweigert den Zugriff',
    ],
  )
})

test('list of runs: the result in words', () => {
  const out = (run) => outcomeText(run, t)
  assert.equal(out({ suite: 'custom', passed: 5, failed: 1, kpis: { severity_counts: {} } }), '5 von 6 bestanden')
  assert.equal(out({ suite: 'security', status: 'passed', kpis: { severity_counts: { info: 2 } } }), 'nichts gefunden')
  assert.equal(out({ suite: 'security', status: 'failed', kpis: { severity_counts: {} } }), '', 'a broken scan found nothing out')
  assert.equal(out({ suite: 'lighthouse', kpis: { scores: { performance: 80, seo: 95 } } }), 'Ladezeit 80 · SEO 95')
  assert.equal(out({ suite: 'smoke' }), '')
})

test('monitoring: every point of a check with its own result', () => {
  const now = 1_800_000_000
  const good = {
    proven: true,
    interval_s: 300,
    last_at: now - 60,
    last_ok: true,
    last_ms: 200,
    last_status: 200,
    slow_ms: 2000,
    contains: 'Shop',
    fails: 0,
    slow: 0,
    cert_from: now - 864e3,
    cert_until: now + 69e5,
  }
  const states = (over, own) => Object.fromEntries(pointsOf({ ...good, ...over }, now, own).map((p) => [p.key, p.state]))
  assert.deepEqual(states({}), { answer: 'ok', text: 'ok', time: 'ok', cert: 'ok' })
  assert.deepEqual(states({ last_ok: false, last_reason: 'text', fails: 1 }), { answer: 'ok', text: 'down', time: 'unknown', cert: 'ok' })
  assert.deepEqual(states({ last_ok: false, last_reason: 'dns', fails: 1, contains: '', cert_check: false }), { answer: 'down', time: 'unknown' })
  assert.deepEqual(states({ kind: 'login', last_ok: false, last_reason: 'login', fails: 1, contains: '' }, { login: {} }), {
    answer: 'ok',
    kind: 'down',
    time: 'unknown',
    cert: 'ok',
  })
  assert.equal(states({ last_ms: 3000 }).time, 'warn')
  assert.deepEqual([...new Set(Object.values(states({ paused: true })))], ['unknown'], 'an old result is not a result')
  for (const p of ['answer', 'text', 'time', 'cert', 'self']) assert.ok(DICT['mon.c.' + p], p)
})

test('a stopped run says how far it came and gives no verdict', () => {
  const run = {
    run_uuid: 'r',
    suite: 'accessibility',
    status: 'cancelled',
    target: U,
    passed: 1,
    failed: 0,
    created_at: '2026-12-28T10:00:00Z',
    kpis: { severity_counts: { medium: 2 }, crawl: { stopped: true, pages: { checked: 3, total: 7 } } },
  }
  const words = (key, vars) => (key === 'st.cancelled' ? 'Abgebrochen' : t(key, vars))
  const seen = [
    ['ok', 'a'],
    ['failed', 'b'],
    ['ok', 'c'],
    ['skipped', 'd'],
  ].map(([state, p]) => ({ url: U + p, state }))
  assert.match(testedText(run, seen, words), /^3 Seiten /)
  assert.match(testedText({ ...run, status: 'passed' }, seen, words), /^4 Seiten /)
  assert.match(outcomeText(run, words), /^3 von 7 Seiten geprüft · 2 /)
  assert.equal(outcomeText({ ...run, kpis: { severity_counts: {}, crawl: { stopped: true, pages: { checked: 1, total: 1 } } } }, words), '1 Seite geprüft')
  for (const key of ['a11y', 'seo', 'qa']) {
    const view = RESULT_SECTIONS[key].view(run, [], { t: (k, v) => (DICT[k] ? words(k, v) : k), number: String })
    assert.deepEqual(
      [view.state, view.headline, view.risk, view.parts.filter((p) => p.state === 'ok')],
      ['unknown', 'Abgebrochen: 3 von 7 Seiten geprüft', undefined, []],
    )
  }
  const whole = { ...run, run_uuid: 'w', status: 'passed', created_at: '2026-12-28T11:00:00Z' }
  assert.deepEqual([comparableRuns([run, whole], whole).length, comparableRuns([whole, run], run).length], [1, 1])
})

test('only runs of the same saved test and the same role are compared', () => {
  const run = (n, suite, more) => ({ run_uuid: 'r' + n, suite, target: U, status: 'passed', created_at: `2026-12-0${n}T08:00:00Z`, ...more })
  const pages = (n, as) => run(n, 'scope', { choice: 'shots', kpis: { crawl: { as }, roles: { labels: [as] } } })
  const runs = [
    run(1, 'custom', { choice: 'saved:a' }),
    run(2, 'custom', { choice: 'saved:b' }),
    run(3, 'custom', { choice: 'saved:a' }),
    pages(4, 'trainer'),
    pages(5, 'student'),
    pages(6, 'trainer'),
    run(7, 'smoke'),
    run(8, 'smoke', { choice: 'standard' }),
  ]
  const before = (n) =>
    comparableRuns(runs, runs[n - 1])
      .slice(1)
      .map((r) => r.run_uuid)
  assert.deepEqual([3, 2, 6, 5, 8].map(before), [['r1'], [], ['r4'], [], ['r7']])
})
