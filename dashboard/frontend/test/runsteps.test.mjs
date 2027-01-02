import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addSteps, elapsed, logLines, MAX_STEPS, stepWords } from '../src/runsteps.js'
import { DICT } from '../src/i18n.js'
import { textOf } from '../src/texts.js'

const t = (key, vars = {}) => textOf(DICT, 'de', key).replace(/\{(\w+)\}/g, (_, k) => vars[k])

test('steps in words: how far, page, role, device', () => {
  assert.deepEqual(stepWords({ n: 1, step: 'page', page: '/kurse', role: 'trainer', device: 'desktop', i: 3, of: 12 }, t), {
    what: 'Seite prüfen',
    about: ['3 von 12', '/kurse', 'Trainer'],
    problem: false,
  })
  assert.deepEqual(stepWords({ n: 1, step: 'failed', title: 'Kasse', role: 'Kundin 1', device: 'iphone' }, t), {
    what: 'Fehlgeschlagen',
    about: ['Kasse', 'Kundin 1', 'iphone'],
    problem: true,
  })
  assert.deepEqual(stepWords({ n: 1, step: 'page', page: '/', i: 1, of: 1 }, t).about, ['/'])
  for (const step of ['new', 'toString']) assert.equal(stepWords({ n: 1, step }, t), null)
})

test('load test: every source says what it did', () => {
  assert.deepEqual(stepWords({ n: 1, step: 'load', source: 'nbg1-2', users: 5, seconds: 60, connect_ms: 0, image: 'v0.1.8' }, t), {
    what: 'Lasttest beginnt',
    about: ['Nürnberg (Hetzner) (Quelle 2)', '5 Nutzer', '60 s Dauer', 'Verbindung zur Website in 0 ms aufgebaut', 'Lasttest-Version v0.1.8'],
    problem: false,
  })
  assert.deepEqual(stepWords({ n: 2, step: 'loadnow', source: 'nbg1', t: 10, users: 5, requests: 52, errors: 0, avg_ms: 28, p95_ms: 66 }, t), {
    what: 'Zwischenstand nach 10 s',
    about: ['Nürnberg (Hetzner)', '5 Nutzer', '52 Anfragen, 0 Fehler', '28 ms im Mittel, 95 % in höchstens 66 ms'],
    problem: false,
  })
  assert.deepEqual(stepWords({ n: 3, step: 'loadfailed', source: 'nbg1', why: 'plan' }, t), {
    what: 'Lasttest nicht möglich',
    about: ['Nürnberg (Hetzner)', 'JMeter-Plan wurde abgelehnt'],
    problem: true,
  })
  assert.equal(stepWords({ n: 4, step: 'load', source: 'nbg1' }, t).problem, true)
  assert.equal(stepWords({ n: 5, step: 'load' }, t), null)
})

test('steps: each once, only the newest stay', () => {
  const list = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ n: from + i }))
  assert.deepEqual(addSteps(list(1, 3), list(2, 5)), list(1, 5))
  const old = list(1, 3)
  assert.equal(addSteps(old, []), old)
  assert.equal(addSteps(list(1, MAX_STEPS), list(MAX_STEPS + 1, MAX_STEPS + 10)).length, MAX_STEPS)
})

test('log: what the job knows stands around the steps, a waiting load test names its locations', () => {
  const wait = (n, state) => ({ n, at: 100 + n, step: 'wait', zone: 'nbg1', state, need: 2, ready: 1 })
  const log = { status: 'cancelled', error_code: 'cancelled', created: 100, started: null, finished: 160, steps: [wait(1, 'start'), wait(2, 'away')] }
  const lines = logLines(log, t)
  assert.deepEqual(
    lines.map((l) => [l.at, l.what]),
    [
      [160, 'Test gestoppt'],
      [102, 'Nürnberg (Hetzner)'],
      [101, 'Nürnberg (Hetzner)'],
      [100, 'Test angelegt'],
    ],
  )
  assert.deepEqual(
    lines.map((l) => l.problem),
    [false, true, false, false],
  )
  assert.deepEqual(lines[2].about, ['Test wird eingereiht', '1 von 2 Quellen bereit'])
  const failed = logLines({ status: 'failed', error_code: 'stalled', created: 1, started: 2, finished: 9, steps: [{ n: 1, at: 3, step: 'login' }] }, t)
  assert.deepEqual(
    failed.map((l) => l.what),
    ['Der Runner hat sich nicht mehr gemeldet.', 'Anmeldung', 'Test begonnen', 'Test angelegt'],
  )
  assert.deepEqual(logLines({ status: 'queued', created: 1, started: null, finished: null, steps: [] }, t).length, 1)
})

test('log: a location never falls back to being queued once its source is on the way', () => {
  const wait = (n, more) => ({ n, at: 100 + n, step: 'wait', zone: 'jp', state: 'start', need: 1, ready: 0, ...more })
  const about = (steps) =>
    logLines({ status: 'running', created: 100, started: null, finished: null, steps }, t)
      .slice(0, -1)
      .map((l) => l.about[0])
      .reverse()
  assert.deepEqual(about([wait(1), wait(2, { sources: ['created'] }), wait(3, { sources: ['preparing'] }), wait(4)]), [
    'Test wird eingereiht',
    'Wird gestartet',
    'Gestartet, wird vorbereitet',
  ])
  assert.deepEqual(about([wait(1, { sources: ['created'] }), wait(2, { state: 'busy' }), wait(3)]), [
    'Wird gestartet',
    'Wartet auf einen freien Platz',
    'Test wird eingereiht',
  ])
})

test('elapsed time', () => {
  assert.deepEqual([-3, 5, 75, 3700].map(elapsed), ['0:00', '0:05', '1:15', '1:01:40'])
})
