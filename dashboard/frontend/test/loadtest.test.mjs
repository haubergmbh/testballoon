import { test } from 'node:test'
import assert from 'node:assert/strict'
import { againPick, againStart, againTarget, canAgain } from '../src/again.js'
import {
  atPlaces,
  atValues,
  fitsTarget,
  isSmall,
  leadTime,
  loadBounds,
  loadErrors,
  loadMinutes,
  loadPayload,
  loadVerdict,
  outOfBounds,
  pathOf,
  PREVIEW_BOUNDS,
  PREVIEW_DEFAULTS,
  roomIn,
  runTimes,
  startZones,
  waitingPlaces,
  zoneUsable,
  againForm,
  chargedText,
  missingSources,
  usedText,
} from '../src/loadtest.js'

test('start values: bounds, whole numbers and a zone', () => {
  const ok = { threads: '25', rampup: 0, duration: 60, zones: ['ash'] }
  assert.deepEqual(loadErrors(ok), [])
  assert.deepEqual(loadPayload(ok), { threads: 25, rampup: 0, duration: 60, zones: ['ash'], path: '/' })
  assert.deepEqual([{ ready: true }, { ready: false, on_demand: true }, { ready: false }].map(zoneUsable), [true, true, false])
  assert.deepEqual(loadErrors({ threads: 501, rampup: '', duration: 1.5, zones: [] }), ['threads', 'rampup', 'duration', 'zones'])
})

test('several sources: limits of the engine, minutes for each, only what differs from one is sent', () => {
  const form = { threads: 10, rampup: 0, duration: 90, zones: ['nbg1', 'ash'], sources: { nbg1: '3', sin: 4 } }
  const choice = { max_sources: 4, max_sources_zone: 3 }
  assert.deepEqual(loadErrors(form, choice), [])
  assert.equal(loadMinutes(form), 8)
  assert.deepEqual(loadPayload(form).sources, { nbg1: 3 })
  assert.deepEqual(loadErrors(form), ['sources']) // an engine that offers one
  assert.deepEqual(loadErrors(form, { ...choice, max_sources: 3 }), ['sources'])
  const zones = form.zones.map((zone) => ({ zone, max_sources: 1 }))
  assert.deepEqual(loadErrors(form, { ...choice, zones }), ['sources'])
  for (const n of ['', '0', '1.5', '4']) assert.deepEqual(loadErrors({ ...form, sources: { nbg1: n } }, choice), ['sources'])
  assert.deepEqual(loadErrors({ ...form, threads: 3 }, choice), ['fewUsers'])
})

test('three zones with three sources each at Hetzner and Bunny, 500 users per source', () => {
  const zones = ['nbg1', 'ash', 'bfra', 'btyo', 'bsyd'].map((zone) => ({ zone, ready: true, max_sources: 3, sources_now: 0 }))
  const choice = { zones, max_sources: 9, max_sources_zone: 3, max_zones: 3, max_users: 4500, providers: { hetzner: 3, bunny: 9 } }
  const form = { threads: 4500, rampup: 0, duration: 60, zones: ['nbg1', 'bfra', 'btyo'], sources: { nbg1: 3, bfra: 3, btyo: 3 } }
  assert.deepEqual(loadBounds(choice).threads, [3, 4500])
  assert.deepEqual(loadErrors(form, choice), [])
  assert.equal(loadMinutes(form), 9)
  assert.deepEqual(loadErrors({ ...form, threads: 4501 }, choice), ['threads'])
  assert.deepEqual(loadErrors({ ...form, sources: { nbg1: 3, bfra: 3 } }, choice), ['manyUsers'])
  assert.deepEqual(loadErrors({ ...form, zones: ['nbg1', 'ash', 'bfra'], sources: { nbg1: 3 } }, choice), ['cloud']) // four at Hetzner
  assert.deepEqual(loadErrors({ ...form, threads: 10, zones: ['nbg1', 'ash', 'bfra', 'btyo'], sources: {} }, choice), ['manyZones'])
  // AWS has a limit of its own, also in a city where Bunny is.
  const three = { ...choice, zones: [...zones, { zone: 'atyo', ready: true, max_sources: 3, sources_now: 0 }], providers: { ...choice.providers, aws: 2 } }
  assert.deepEqual(loadErrors({ ...form, threads: 10, zones: ['btyo', 'atyo'], sources: { btyo: 3, atyo: 2 } }, three), [])
  assert.deepEqual(loadErrors({ ...form, threads: 10, zones: ['btyo', 'atyo'], sources: { atyo: 3 } }, three), ['cloud'])
  assert.deepEqual([roomIn({ ...form, sources: { nbg1: 3 } }, choice, 'ash'), roomIn({ ...form, sources: { nbg1: 3 } }, choice, 'btyo')], [0, 4])
  assert.deepEqual(
    [leadTime(choice, 'nbg1'), leadTime(choice, 'bfra')],
    [
      [3, 10],
      [3, 10],
    ],
  )
  // The limit of the account, as part of what the server says.
  const limited = { ...choice, max_users: 500, max_minutes: 15 }
  assert.deepEqual(
    [loadBounds(limited).threads, loadBounds(limited).duration, loadBounds(choice).duration, loadBounds(limited).rampup],
    [
      [3, 500],
      [60, 900],
      [60, 3600],
      [0, 900],
    ],
  )
  assert.deepEqual(loadErrors({ ...form, threads: 501, duration: 901 }, limited), ['threads', 'duration'])
  // An engine from before takes 500 users from all sources together, free accounts have one source.
  assert.deepEqual(loadBounds({ zones, max_sources: 9 }).threads, [3, 500])
  assert.deepEqual(loadBounds({ ...choice, zones: [{ zone: 'nbg1', max_sources: 1 }] }).threads, [3, 500])
})

test('lead time: a new server where none runs or too few, the slowest zone decides', () => {
  const choice = {
    zones: [
      { zone: 'nbg1', ready: true, sources_now: 1 },
      { zone: 'ash', ready: false, on_demand: true },
      { zone: 'sin', ready: true },
    ],
  }
  assert.deepEqual(
    [leadTime(choice, 'nbg1', 1), leadTime(choice, 'nbg1', 2), leadTime(choice, 'ash'), leadTime(choice, 'sin', 3)],
    [
      [0, 0],
      [3, 10],
      [3, 10],
      [0, 0],
    ],
  )
  const form = { threads: 10, duration: 90, zones: ['nbg1', 'ash'], sources: {} }
  assert.deepEqual(runTimes(form, choice), { lead: [3, 10], test: 2, total: [5, 12], waitFor: ['ash'] })
  assert.deepEqual(runTimes({ ...form, zones: ['nbg1'] }, choice), { lead: [0, 0], test: 2, total: [2, 2], waitFor: [] })
})

test('mistakes belong to a step of the dialog', () => {
  const errors = ['threads', 'zones', 'fewUsers']
  assert.deepEqual([atValues(errors), atPlaces(errors)], [['threads'], ['zones', 'fewUsers']])
})

test('waiting: what is ready per zone, also from an engine that only names what is missing', () => {
  const params = { zones: ['nbg1', 'ash'], sources: { ash: 2 } }
  const states = (live, started) => waitingPlaces({ params, ...live }, started).map((p) => p.state)
  assert.deepEqual(states({ waiting_places: [{ zone: 'ash', need: 2, ready: 1, state: 'start' }], waiting_for: ['ash'] }), ['ready', 'start'])
  assert.deepEqual(states({ waiting_for: ['ash'] }), ['ready', 'busy'])
  assert.deepEqual(states({}), ['unknown', 'unknown'])
  assert.deepEqual(waitingPlaces({ params }, true)[1], { zone: 'ash', state: 'ready', need: 2, ready: 2 })
})

test('small tests without minutes: one source, few users, short, no uploaded plan', () => {
  const free = { users: 100, minutes: 10, tests: 5, hours: 5 }
  const form = { threads: '100', rampup: 0, duration: 600, zones: ['nbg1'] }
  assert.ok(isSmall(form, free))
  assert.ok(isSmall(form, free, 'load'))
  assert.ok(!isSmall(form, undefined))
  assert.ok(!isSmall(form, free, 'jmx'))
  for (const more of [{ threads: 101 }, { duration: 601 }, { zones: ['nbg1', 'ash'] }, { sources: { nbg1: 2 } }])
    assert.ok(!isSmall({ ...form, ...more }, free))
})

test('own runner: the fixed limits of the preview', () => {
  assert.deepEqual(outOfBounds(PREVIEW_DEFAULTS, PREVIEW_BOUNDS), [])
  assert.deepEqual(outOfBounds({ threads: '100', duration: '600' }, PREVIEW_BOUNDS), [])
  assert.deepEqual(outOfBounds({ threads: 101, duration: 59 }, PREVIEW_BOUNDS), ['threads', 'duration'])
  assert.deepEqual(outOfBounds({ threads: 2, duration: 60 }, PREVIEW_BOUNDS), ['threads'])
  assert.deepEqual(outOfBounds({ threads: 3, duration: 60 }, PREVIEW_BOUNDS), [])
  assert.deepEqual(outOfBounds({ threads: '', duration: 601 }, PREVIEW_BOUNDS), ['threads', 'duration'])
})

test('verdict: names the error limit only when it decided', () => {
  const run = (status, kpis) => loadVerdict({ status, kpis })
  assert.equal(run('passed', { samples: 5, error_pct: 0 }), null) // run from before the limit was sent
  assert.equal(run('failed', { max_error_pct: 5 }), null)
  assert.equal(run('failed', { samples: 5, error_pct: 0, max_error_pct: 5 }), null) // JMeter itself failed
  assert.equal(run('failed', { samples: 0, error_pct: 0, max_error_pct: 5 }).key, 'load.noAnswer')
  assert.equal(run('failed', { samples: 5, error_pct: 20, max_error_pct: 5 }).key, 'load.limitBad')
  assert.equal(run('passed', { samples: 5, error_pct: 5, max_error_pct: 5 }).key, 'load.limitOk')
})

test('recordings: the uuid goes along and only the own site fits', () => {
  assert.equal(loadPayload({ threads: 1, rampup: 0, duration: 1, zones: ['ash'], plan: 'r1' }).plan, 'r1')
  assert.ok(fitsTarget({ target: 'app.example.com' }, 'https://app.example.com/login'))
  assert.ok(!fitsTarget({ target: 'app.example.com' }, 'other.example.com'))
  assert.ok(fitsTarget({ target: 'app.example.com' }, '')) // target not known yet, Moodle decides
})

test('a load test from our zones starts with one zone and the path of the address', () => {
  assert.deepEqual(
    startZones([
      { zone: 'sin', on_demand: true },
      { zone: 'ash', ready: true },
    ]),
    ['ash'],
  )
  assert.deepEqual(startZones([{ zone: 'sin' }, { zone: 'ash', on_demand: true }]), ['ash'])
  assert.deepEqual(
    startZones([
      { zone: 'bfra', ready: true },
      { zone: 'nbg1', on_demand: true },
    ]),
    ['nbg1'],
  )
  assert.deepEqual(startZones([]), [])
  assert.equal(pathOf('https://a.example/kurse?id=2#x'), '/kurse?id=2')
  assert.equal(pathOf('https://a.example'), '/')
  assert.equal(pathOf('a.example'), '/')
})

test('an earlier load test fills the start dialog', () => {
  const zones = [
    { zone: 'nbg1', ready: true },
    { zone: 'ash', on_demand: true },
  ]
  const params = { threads: 20, rampup: 5, duration: 60, zones: ['nbg1'], path: '/kurse', asked: { zones: ['nbg1', 'ash'], sources: { ash: 2 }, threads: 60 } }
  assert.deepEqual(againForm(params, zones), { threads: 60, rampup: 5, duration: 60, plan: '', path: '/kurse', zones: ['nbg1', 'ash'], sources: { ash: 2 } })
  assert.deepEqual(againForm(params, zones.slice(0, 1)).sources, {}) // that location is not offered now
  assert.deepEqual(againForm({ ...params, asked: null, zones: ['sin'] }, zones).zones, ['nbg1'])
})

test('what did not start and what a run was charged', () => {
  assert.deepEqual(missingSources({ zones: ['nbg1', 'ash', 'sin'], sources: { ash: 2 } }, { sources: { nbg1: 1, ash: 1 } }), [
    { zone: 'ash', need: 2, missing: 1 },
    { zone: 'sin', need: 1, missing: 1 },
  ])
  const t = (k, v) => k + (v ? v.n : '')
  assert.deepEqual(
    [null, undefined, 0, 1, 6].map((m) => chargedText(t, m)),
    ['', '', 'load.free', 'load.minutes11', 'load.minutesN6'],
  )
  assert.equal(usedText(t, 0), 'load.usedNone')
})

test('only tests the dialog knows can be started again', () => {
  const run = (suite, more) => ({ run_uuid: 'r', suite, ...more })
  assert.deepEqual(
    ['load', 'accessibility', 'lighthouse', 'basecheck', 'security', 'smoke', 'custom'].filter((s) => canAgain(run(s))),
    ['load', 'accessibility', 'lighthouse', 'basecheck', 'security', 'smoke', 'custom'],
  )
  assert.equal(canAgain(run('performance', { taskOnly: true })), true)
  assert.equal(canAgain(run('accessibility', { taskOnly: true })), false)
  assert.equal(
    againTarget(
      [
        { uuid: 'a', domain: 'a.example' },
        { uuid: 'b', domain: 'b.example' },
      ],
      'https://b.example/x',
    ),
    'b',
  )
})

test('an earlier run fills the start dialog with its choice, an unknown one asks to check it', () => {
  const start = (suite, choice) => againStart({ run_uuid: 'r', suite, choice, target: 'https://a.example/x' })
  const saved = start('custom', 'saved:s1')
  assert.equal(saved.kind, 'qa')
  assert.equal(saved.opts.section, 'smoke')
  assert.deepEqual(saved.opts.pick, { what: 'saved', spec: 's1', sure: true })
  assert.equal(start('security', 'active').opts.pick.what, 'active')
  assert.equal(againPick('roles').sure, false)
  assert.deepEqual(againPick(null), { what: '', spec: '', sure: false })
  assert.equal(start('basecheck').opts.section, undefined)
  assert.equal(start('accessibility').opts.section, undefined)
})

test('state of each source while a load test waits', async () => {
  const { sourceStates } = await import('../src/loadtest.js')
  assert.deepEqual(sourceStates({ need: 3, ready: 1, state: 'start', sources: ['ready', 'created'] }), ['ready', 'created', 'start'])
  assert.deepEqual(sourceStates({ need: 2, ready: 1, state: 'busy' }), ['ready', 'busy']) // an older engine
})
