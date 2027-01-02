import { test } from 'node:test'
import assert from 'node:assert/strict'
import { againPick, againStart, againTarget, canAgain } from '../src/again.js'
import {
  atPlaces,
  atValues,
  fitsTarget,
  isSmall,
  loadBounds,
  loadErrors,
  loadMinutes,
  minutesAgreed,
  rateOf,
  durations,
  fitDuration,
  leastNote,
  minutesNote,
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
  stopNote,
  timeText,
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
  // The limit of the account, as part of what the server says.
  const limited = { ...choice, max_users: 500, max_minutes: 15 }
  assert.deepEqual(
    [loadBounds(limited).threads, loadBounds(limited).duration, loadBounds(choice).duration, loadBounds(limited).rampup],
    [
      [3, 500],
      [60, 900],
      [60, 7200],
      [0, 900],
    ],
  )
  assert.deepEqual(loadErrors({ ...form, threads: 501, duration: 901 }, limited), ['threads', 'duration'])
  // An engine from before takes 500 users from all sources together, free accounts have one source.
  assert.deepEqual(loadBounds({ zones, max_sources: 9 }).threads, [3, 500])
  assert.deepEqual(loadBounds({ ...choice, zones: [{ zone: 'nbg1', max_sources: 1 }] }).threads, [3, 500])
})

test('long tests read as minutes', () => {
  const t = (key, { n }) => n + (key === 'trig.sumMinutes' ? ' min' : ' s')
  assert.deepEqual(
    [60, 90, 120, 150, 7200].map((s) => timeText(t, s)),
    ['60 s', '90 s', '2 min', '2:30 min', '120 min'],
  )
  assert.deepEqual(runTimes({ duration: 7200 }).test, 120)
})

test('what stopping costs, before the start', () => {
  const rates = [
    { users: 300, minutes: 1, least: 5 },
    { users: 500, minutes: 1, least: 10 },
  ]
  const note = (threads, zones, r = rates) => stopNote({ threads, duration: 600, zones }, r)
  assert.deepEqual(note(500, ['nbg1']), { key: 'trig.loadStop', minutes: 10, block: 5 })
  assert.deepEqual(note(300, ['nbg1']), { key: 'trig.loadStopBlock', minutes: 5, block: 5 })
  assert.deepEqual(note(200, ['nbg1', 'ash']), { key: 'trig.loadStopEachBlock', minutes: 5, block: 5 })
  assert.deepEqual(note(800, ['nbg1', 'ash']), { key: 'trig.loadStopEach', minutes: 10, block: 5 })
  assert.deepEqual(note(500, ['nbg1'], null), { key: 'trig.loadStop1', minutes: 1, block: 5 })
})

test('lead time and end of the test', () => {
  assert.deepEqual(runTimes({ duration: 90 }), { test: 2, total: 4 })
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
  const early = run('failed', { samples: 5, error_pct: 4, max_error_pct: 5, stopped_s: 126 })
  assert.deepEqual(early, { key: 'load.stoppedErrors', limit: 5, time: '2:06' })
  const mine = run('passed', { samples: 5, error_pct: 0, max_error_pct: 5, stopped_s: 126, stopped_by_user: true })
  assert.equal(mine.key, 'load.stoppedUser')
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
  assert.deepEqual(saved.opts.pick, { what: 'saved', spec: 's1', shots: true, sure: true })
  assert.equal(start('security', 'active').opts.pick.what, 'active')
  assert.equal(againPick('roles').sure, false)
  assert.deepEqual(againPick(null), { what: '', spec: '', shots: true, sure: false })
  assert.equal(againPick('pages', 'false').shots, false)
  assert.equal(start('basecheck').opts.section, undefined)
  assert.equal(start('accessibility').opts.section, undefined)
})

test('state of each source while a load test waits', async () => {
  const { sourceStates } = await import('../src/loadtest.js')
  assert.deepEqual(sourceStates({ need: 3, ready: 1, state: 'start', sources: ['ready', 'created'] }), ['ready', 'created', 'start'])
  assert.deepEqual(sourceStates({ need: 2, ready: 1, state: 'busy' }), ['ready', 'busy']) // an older engine
})

test('many users per source use more minutes, as TestBalloon says it', () => {
  const rates = [
    { users: 100, minutes: 1 },
    { users: 500, minutes: 2 },
  ]
  const form = { threads: 100, rampup: 0, duration: 600, zones: ['nbg1'] }
  assert.deepEqual(
    [100, 101, 500].map((threads) => loadMinutes({ ...form, threads }, rates)),
    [10, 20, 20],
  )
  // The source with the most counts for all of them.
  assert.deepEqual([rateOf({ ...form, threads: 200, zones: ['nbg1', 'ash'] }, rates), rateOf({ ...form, threads: 201, zones: ['nbg1', 'ash'] }, rates)], [1, 2])
  assert.deepEqual([rateOf({ ...form, threads: 500 }), rateOf({ ...form, threads: 500 }, [])], [1, 1]) // an older account
  assert.deepEqual(minutesNote({ ...form, threads: 101 }, 15, rates), { key: 'trig.loadMissing', n: 20, left: 15, missing: 5 })
  // One of two locations is missing: the rest costs 20 minutes, both would have cost 40.
  const params = { threads: 400, duration: 600, zones: ['nbg1', 'ash'] }
  assert.deepEqual([minutesAgreed(params, { sources: { nbg1: 1 }, minutes: 20 }), minutesAgreed(params, { sources: { nbg1: 1 }, minutes: 10 })], [40, 20])
})

test('durations come in steps of five minutes, as long as the users need', () => {
  const rates = [
    { users: 300, minutes: 1, least: 5 },
    { users: 500, minutes: 1, least: 10 },
  ]
  const choice = { zones: [{ zone: 'nbg1', ready: true }], max_users: 500, max_minutes: 120, rates }
  const start = { threads: 300, rampup: 0, duration: 300, zones: ['nbg1'], sources: {} }
  assert.deepEqual([durations(start, choice).length, durations(start, choice)[0], durations(start, choice).at(-1)], [24, 5, 120])
  assert.deepEqual(durations({ ...start, threads: 301 }, { ...choice, max_minutes: 22 }), [10, 15, 20])
  assert.deepEqual(durations(start, { ...choice, rates: null, max_minutes: 15 }), [5, 10, 15]) // an older account
  const fit = (more, c = choice) => fitDuration({ ...start, ...more }, c)
  // The next step, and what was wanted stays known.
  assert.deepEqual([fit({ duration: 90 }).duration, fit({ duration: 90 }).own, fit({ duration: 301 }).duration], [300, 90, 600])
  assert.deepEqual([fit({ threads: 500 }).duration, fit({ threads: 500, sources: { nbg1: 2 } }).duration], [600, 300])
  assert.deepEqual([fit({ duration: 7200 }, { ...choice, max_minutes: 15 }).duration, fit({ duration: 'x' }).duration], [900, 7200])
  assert.equal('own' in loadPayload(fit({})), false)
  assert.deepEqual(loadErrors({ ...start, threads: 301 }, choice), ['short'])
  assert.deepEqual(atValues(['short']), ['short'])
  // Small tests without minutes have limits of their own.
  const free = { ...choice, free: { users: 100, minutes: 10 } }
  const small = { ...start, threads: 10, duration: 60, free: true }
  assert.deepEqual([fitDuration(small, free).duration, loadErrors(small, free)], [60, []])
  assert.equal(fitDuration({ ...small, free: false }, free).duration, 300)
  assert.equal(fitDuration({ ...small, threads: 101 }, free).duration, 300)
  assert.equal(fitDuration(small, free, 'jmx').duration, 300)
})

test('the minimum duration in one sentence', () => {
  const rates = [
    { users: 300, least: 5 },
    { users: 500, least: 10 },
  ]
  assert.deepEqual(leastNote(rates), { key: 'trig.loadLeastFrom', least: 5, from: 301, most: 10 })
  assert.deepEqual(leastNote(rates.slice(0, 1)), { key: 'trig.loadLeast', least: 5 })
  assert.deepEqual([leastNote([]), leastNote(null), leastNote([{ users: 500, least: 1 }])], [null, null, null])
})
