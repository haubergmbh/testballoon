import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addSamples, byZone, clock, looksBlocked, nextAfter, overview, series, shownPlace, targetPlace, trend } from '../src/loadlive.js'
import { loadErrors, loadPayload, minutesNote, usersText } from '../src/loadtest.js'
import { cloudOf, learnZones, placeRows, levelOf, LEVELS, LOCAL_ZONE, pointOf, sourcesOf, ZONES, zoneColors, zoneName, zoneNames } from '../src/zones.js'
import { project, unproject } from '../src/worldmap.js'
import { CITIES } from '../src/cities.js'
import { findCities, nearestCity, parseCities } from '../src/citysearch.js'

const s = (zone, t, more = {}) => ({
  zone,
  t,
  span_ms: 2000,
  users: 10,
  requests: 20,
  errors: 0,
  avg_ms: 100,
  p95_ms: 200,
  connect_ms: 10,
  codes: { '2xx': 20 },
  ...more,
})

test('samples count once and stay in order of time', () => {
  const first = addSamples([], [s('ash', 4), s('nbg1', 2), s('nbg1', 2)])
  assert.deepEqual(
    first.map((x) => x.zone + x.t),
    ['nbg12', 'ash4'],
  )
  assert.equal(addSamples(first, [s('ash', 4)]), first)
})

test('the next question waits for the slowest zone, but not for a silent one', () => {
  assert.equal(nextAfter([], ['nbg1']), -1)
  assert.equal(nextAfter([s('nbg1', 10), s('ash', 6)], ['nbg1', 'ash']), 6)
  assert.equal(nextAfter([s('nbg1', 10)], ['nbg1', 'ash']), -1)
  assert.equal(nextAfter([s('nbg1', 100)], ['nbg1', 'ash']), 40)
})

test('values of several zones add up, averages are weighted by requests', () => {
  const rows = [s('nbg1', 2), s('ash', 2, { requests: 60, errors: 8, avg_ms: 300, connect_ms: 90, codes: { '2xx': 52, '5xx': 8 } })]
  const { now, before, zones } = overview(rows, ['nbg1', 'ash'])
  assert.equal(now.users, 20)
  assert.equal(now.rps, 40)
  assert.equal(now.avg_ms, 250)
  assert.equal(now.error_pct, 10)
  assert.deepEqual(now.codes, { '2xx': 72, '5xx': 8 })
  assert.equal(before, null) // no trend before both windows are full
  assert.equal(zones[1].connect_ms, 90)
  assert.equal(overview([], ['nbg1']).now.avg_ms, null)
  // At the end the users stop one by one: the test still had 10.
  const [end] = overview([s('nbg1', 2), s('nbg1', 4, { users: 1 })], ['nbg1']).zones
  assert.deepEqual([end.maxUsers, end.now.users], [10, 1])
  const t = (key, { n }) => n + (key === 'live.usersN1' ? ' user' : ' users')
  assert.deepEqual([usersText(t, 1), usersText(t, '10'), usersText(t, 1000, '1,000')], ['1 user', '10 users', '1,000 users'])
})

test('several sources of a zone are one line; a moment still missing a source waits', () => {
  const ids = sourcesOf({ zones: ['nbg1', 'ash'], sources: { nbg1: 2 } })
  assert.deepEqual(ids, ['nbg1', 'nbg1-2', 'ash'])
  const rows = [
    s('nbg1', 2),
    s('nbg1-2', 2, { requests: 60, errors: 30, avg_ms: 300, connect_ms: 4, codes: { '2xx': 30, '4xx': 30, blocked: 30 } }),
    s('ash', 2),
    s('nbg1', 4),
    s('ash', 4),
  ]
  const live = byZone(rows, ids)
  assert.deepEqual(
    live.map((x) => x.zone + x.t),
    ['nbg12', 'ash2', 'ash4'],
  )
  assert.deepEqual(live[0], {
    zone: 'nbg1',
    t: 2,
    span_ms: 2000,
    users: 20,
    requests: 80,
    errors: 30,
    avg_ms: 250,
    connect_ms: 4,
    codes: { '2xx': 50, '4xx': 30, blocked: 30 },
  })
  assert.equal(overview(live, ['nbg1', 'ash']).zones[0].now.rps, 40)
  assert.equal(byZone(rows, ids, false).length, 4) // finished: nothing more comes
  assert.equal(byZone([...rows, s('nbg1', 14)], ids).filter((x) => x.zone === 'nbg1').length, 2) // a silent source does not stop the zone
  const one = [s('nbg1', 2)]
  assert.equal(byZone(one, ['nbg1']), one)
  assert.equal(nextAfter(rows, ids), 2)
  assert.equal(
    zoneNames((k) => k, 'nbg1 (2), ash, Dev'),
    'zone.nbg1 (trig.cloud.hetzner) (2), zone.ash (trig.cloud.hetzner), Dev',
  )
})

test('a blocked address shows by many 403 and 429, not by a few', () => {
  assert.ok(looksBlocked({ blocked: 20 }, 100))
  assert.ok(!looksBlocked({ blocked: 19 }, 100))
  assert.ok(!looksBlocked({ blocked: 100 }, 1000))
  assert.ok(!looksBlocked({ '4xx': 100 }, 100))
})

test('trend ignores noise', () => {
  assert.equal(trend(103, 100), 'same')
  assert.equal(trend(120, 100), 'up')
  assert.equal(trend(0, 4), 'down')
  assert.equal(trend(0, 0), 'same')
  assert.equal(trend(7, 4, 20), 'same')
  assert.equal(trend(400, 300, 20), 'up')
  assert.equal(trend(1, null), '')
})

test('lines: one per zone, no rate from the short last sample', () => {
  const lines = series([s('nbg1', 3), s('nbg1', 4, { span_ms: 10 }), s('nbg1', 6, { requests: 0, avg_ms: null })], ['nbg1', 'ash'])
  assert.deepEqual(lines.rps, {
    nbg1: [
      [4, 10],
      [6, 0],
    ],
    ash: [],
  })
  assert.deepEqual(lines.errors.nbg1, [
    [4, 0],
    [6, null],
  ])
})

test('place of the target: near one zone, spread, unknown', () => {
  const at = (...ms) => targetPlace(ms.map((connect_ms, i) => ({ zone: ['nbg1', 'ash', 'sin'][i], connect_ms })))
  assert.deepEqual(at(4, 95, 160), { kind: 'near', zone: 'nbg1' })
  assert.deepEqual(at(27, 108, 189), { kind: 'near', zone: 'nbg1' }) // measured with real servers
  assert.equal(at(4, 5, 160).kind, 'spread')
  // Nuremberg and Frankfurt lie 190 km apart: one place can be close to both.
  assert.deepEqual(
    targetPlace([
      { zone: 'nbg1', connect_ms: 5 },
      { zone: 'bfra', connect_ms: 2 },
    ]),
    { kind: 'near', zone: 'bfra' },
  )
  assert.equal(at(80, 95).kind, 'unknown')
  assert.equal(at(null).kind, '')
})

test('place on the map: own choice, then the address, then the estimate; never the address of a CDN', () => {
  const own = { lat: 1, lon: 2 },
    found = { lat: 3, lon: 4 }
  assert.deepEqual(shownPlace(own, found, { kind: 'spread' }), { kind: 'set', ...own })
  assert.deepEqual(shownPlace(null, found, { kind: 'unknown' }), { kind: 'found', ...found })
  assert.deepEqual(shownPlace(null, found, { kind: 'spread' }), { kind: 'spread' })
  const near = { kind: 'near', zone: 'nbg1' }
  const frankfurt = { lat: 50.12, lon: 8.68 },
    california = { lat: 37.77, lon: -122.42 }
  assert.equal(shownPlace(null, frankfurt, near, [{ zone: 'nbg1', connect_ms: 3 }]).kind, 'found')
  assert.equal(shownPlace(null, frankfurt, { kind: 'unknown' }, [{ zone: 'sin', connect_ms: 189 }]).kind, 'found')
  assert.equal(shownPlace(null, california, near, [{ zone: 'nbg1', connect_ms: 4 }]), near) // from one zone alone
  assert.equal(
    shownPlace(null, california, near, [
      { zone: 'nbg1', connect_ms: null },
      { zone: 'ash', connect_ms: 62 },
    ]).kind,
    'found',
  )
  assert.deepEqual(shownPlace(null, null, { kind: 'near', zone: 'ash' }), { kind: 'near', zone: 'ash' })
})

test('start with several zones', () => {
  const form = { threads: 3, rampup: 0, duration: 61, zones: ['nbg1', 'sin'], path: '/a', plan: '' }
  assert.deepEqual(loadErrors(form), [])
  assert.deepEqual(loadPayload(form), { threads: 3, rampup: 0, duration: 61, zones: ['nbg1', 'sin'], path: '/a' })
  assert.equal(loadPayload({ ...form, plan: 'rec-uuid' }).path, undefined)
  assert.deepEqual(loadErrors({ ...form, threads: 1 }), ['threads'])
  assert.deepEqual(loadErrors({ ...form, zones: [] }), ['zones'])
  assert.deepEqual(minutesNote(form), { key: 'trig.loadMinutes', n: 4 })
  assert.deepEqual(minutesNote(form, 4), { key: 'trig.loadLeft', n: 4, left: 4 })
  assert.deepEqual(minutesNote(form, 1), { key: 'trig.loadMissing', n: 4, left: 1, missing: 3 })
})

test('every zone of the engine has a colour and a place on the map', () => {
  for (const z of ZONES) assert.ok(pointOf(z) && LEVELS.includes(levelOf(z)), z)
  for (const a of ZONES)
    for (const b of ZONES)
      for (const c of ZONES) {
        const chosen = [...new Set([a, b, c])]
        const colors = zoneColors(chosen)
        assert.equal(new Set(chosen.map((z) => colors[z])).size, chosen.length, chosen.join())
        assert.deepEqual(zoneColors([...chosen].reverse()), colors)
      }
  assert.equal(zoneColors(['btyo', 'nbg1']).nbg1, zoneColors([LOCAL_ZONE])[LOCAL_ZONE])
  assert.equal(clock(75.4), '1:15')
})

test('a zone this version does not know takes name, cloud, level and place from the engine', () => {
  assert.equal(pointOf('xosl'), null)
  learnZones([
    { zone: 'xosl', provider: 'newcloud', level: 'world', lat: 59.9, lon: 10.7, names: { en: 'Oslo' } },
    { zone: 'nbg1', provider: 'hetzner', names: { en: 'Nuremberg 2' } },
  ])
  assert.deepEqual([cloudOf('xosl'), levelOf('xosl'), zoneName((k) => k, 'xosl')], ['newcloud', 'world', 'Oslo (newcloud)'])
  assert.ok(pointOf('xosl')[1] < pointOf('nbg1')[1])
  assert.deepEqual([cloudOf('nbg1'), zoneName((k) => k, 'nbg1')], ['hetzner', 'Nuremberg 2 (trig.cloud.hetzner)'])
  assert.deepEqual([levelOf('nbg1'), pointOf('nbg1').length], ['de', 2]) // what the engine does not say stays
  learnZones(placeRows({ xosl: { provider: 'newcloud', names: { en: 'old name' } }, xrig: { provider: 'newcloud', names: { en: 'Riga' } } }), true)
  assert.deepEqual([zoneName((k) => k, 'xosl'), zoneName((k) => k, 'xrig')], ['Oslo (newcloud)', 'Riga (newcloud)']) // an earlier run
  assert.equal(new Set(Object.values(zoneColors(['xosl', 'spar', 'nbg1']))).size, 3)
})

test('map coordinates: the zones are where the land areas say, and back again', () => {
  for (const [zone, lon, lat] of [
    ['nbg1', 11.08, 49.45],
    ['ash', -77.49, 39.04],
    ['sin', 103.85, 1.29],
    ['bfra', 8.68, 50.11],
    ['bsyd', 151.21, -33.87],
    ['asao', -46.63, -23.55],
    ['acpt', 18.42, -33.92],
    ['abom', 72.88, 19.08],
    ['atyo', 139.69, 35.69],
    ['asyd', 151.21, -33.87],
  ]) {
    const [x, y] = project(lon, lat)
    assert.ok(Math.hypot(x - pointOf(zone)[0], y - pointOf(zone)[1]) < 1, zone)
    const back = unproject(x, y)
    assert.ok(Math.abs(back.lon - lon) < 0.02 && Math.abs(back.lat - lat) < 0.02)
  }
  assert.equal(unproject(0, 20), null) // beside the globe
})

test('city search and the name of a point', () => {
  const cities = parseCities(CITIES)
  assert.ok(cities.length > 4000 && cities.every((c) => c.de && Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180))
  assert.equal(findCities(cities, 'qqq')[0], undefined)
  assert.equal(findCities(cities, 'münch')[0].en, 'Munich')
  assert.equal(findCities(cities, 'Munich')[0].de, 'München')
  assert.equal(findCities(cities, 'nurn')[0].de, 'Nürnberg')
  assert.deepEqual(findCities(cities, 'x'), [])
  assert.equal(nearestCity(cities, { lat: 52.5, lon: 13.4 }).de, 'Berlin')
  assert.equal(nearestCity(cities, { lat: 30, lon: -40 }), null) // Atlantic
})
