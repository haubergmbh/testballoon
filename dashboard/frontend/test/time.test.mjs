// Unit tests for the dashboard time helpers. Run: npm test (node --test).
// Timestamps render as a WRITTEN long date + short time in the profile locale + timezone; tests inject both
// explicitly so they stay deterministic. The combined connector ("um"/"at"/",") is CLDR-version dependent, so
// those assertions match by regex rather than an exact string.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  hasOffset,
  toIso,
  parseTs,
  fmtParts,
  fmtDateTime,
  fmtShort,
  fmtClock,
  fmtDur,
  localeFor,
  automaticTz,
  chosenTz,
  profileTz,
  setTimezone,
  timezones,
  fmtDay,
} from '../src/time.js'

const DE = { timeZone: 'Europe/Berlin', locale: 'de-DE' }
const UTC_DE = { timeZone: 'UTC', locale: 'de-DE' }
const UTC_EN = { timeZone: 'UTC', locale: 'en-GB' }

test('hasOffset detects trailing UTC offset / Z, not naive timestamps', () => {
  assert.equal(hasOffset('2026-09-29 05:50:32+00:00'), true)
  assert.equal(hasOffset('2026-09-29T05:50:32+02:00'), true)
  assert.equal(hasOffset('2026-09-29 05:50:32-0500'), true)
  assert.equal(hasOffset('2026-09-29T05:50:32Z'), true)
  assert.equal(hasOffset('2026-09-29 05:50:32'), false)
  assert.equal(hasOffset('2026-09-29 05:50:32.123456'), false)
  assert.equal(hasOffset(''), false)
})

test('toIso turns the server space form into parseable ISO', () => {
  assert.equal(toIso('2026-09-29 05:50:32+00:00'), '2026-09-29T05:50:32+00:00')
  assert.equal(new Date(toIso('2026-09-29 05:50:32+00:00')).getTime(), Date.UTC(2026, 8, 29, 5, 50, 32))
})

test('parseTs resolves the same absolute instant regardless of offset notation', () => {
  const utc = parseTs('2026-09-29 05:50:32+00:00')
  const berlin = parseTs('2026-09-29 07:50:32+02:00') // same instant
  assert.equal(utc.zoneKnown, true)
  assert.equal(utc.date.getTime(), berlin.date.getTime())
})

test('parseTs flags a missing source zone (zoneKnown=false), never guessing', () => {
  const p = parseTs('2026-09-29 05:50:32')
  assert.equal(p.zoneKnown, false)
})

test('Unix seconds (queued runs) render as a date, not as a raw number', () => {
  const epoch = Date.UTC(2026, 8, 29, 5, 50, 32) / 1000
  assert.equal(parseTs(epoch).zoneKnown, true)
  assert.match(fmtDateTime(epoch, DE), /^29\. September 2026.*07:50$/)
  assert.equal(fmtParts(String(epoch), DE).time, '07:50')
})

test('localeFor maps Moodle lang codes to BCP-47 (de → de-DE, else en-GB)', () => {
  assert.equal(localeFor('de'), 'de-DE')
  assert.equal(localeFor('de_du'), 'de-DE')
  assert.equal(localeFor('en'), 'en-GB')
  assert.equal(localeFor(''), 'en-GB')
})

test('fmtParts renders a written long date + short time in the requested zone', () => {
  // 05:50 UTC → 07:50 in Berlin (CEST, +02:00) on that date.
  const berlin = fmtParts('2026-09-29 05:50:32+00:00', DE)
  assert.equal(berlin.date, '29. September 2026')
  assert.equal(berlin.time, '07:50')
  assert.equal(berlin.unknownZone, false)

  const utc = fmtParts('2026-09-29 05:50:32+00:00', UTC_DE)
  assert.equal(utc.date, '29. September 2026')
  assert.equal(utc.time, '05:50')
})

test('fmtParts localises the month name to the profile language', () => {
  assert.equal(fmtParts('2026-09-29 05:50:32+00:00', UTC_EN).date, '29 September 2026')
})

test('fmtParts echoes the wall-clock (as UTC) and flags unknownZone when no offset is present', () => {
  const p = fmtParts('2026-09-29 05:50:32', UTC_DE)
  assert.equal(p.date, '29. September 2026')
  assert.equal(p.time, '05:50') // NOT converted — the delivered wall-clock, rendered as-is
  assert.equal(p.unknownZone, true)
})

test('fmtParts handles empty input as a neutral dash', () => {
  const p = fmtParts('')
  assert.equal(p.date, '—')
  assert.equal(p.time, '')
  assert.equal(p.unknownZone, false)
})

test('fmtDateTime joins the written date and time (connector is locale-driven)', () => {
  const de = fmtDateTime('2026-09-29 05:50:32+00:00', UTC_DE)
  assert.match(de, /^29\. September 2026.*05:50$/)
  const en = fmtDateTime('2026-09-29 05:50:32+00:00', UTC_EN)
  assert.match(en, /^29 September 2026.*05:50$/)
  assert.equal(fmtDateTime(''), '—')
})

test('fmtDateTime falls back to the joined wall-clock echo on an unknown zone', () => {
  assert.match(fmtDateTime('2026-09-29 05:50:32', UTC_DE), /^29\. September 2026, 05:50$/)
})

test('fmtDur formats milliseconds', () => {
  assert.equal(fmtDur(0), '—')
  assert.equal(fmtDur(null), '—')
  assert.equal(fmtDur(340), '< 1s')
  assert.equal(fmtDur(4200), '4s')
  assert.equal(fmtDur(185000), '3m 5s')
})

test('chart axes use the zone of the run list', () => {
  const opts = { locale: 'de-DE', timeZone: 'Europe/Berlin' }
  assert.equal(fmtShort('2026-12-26 13:05:00+00:00', opts), '26.12., 14:05')
  assert.equal(fmtShort('2026-12-26 13:05:00', opts), '26.12., 13:05')
  assert.equal(fmtShort('', opts), '')
})

test('the chosen time zone applies to every time, an unknown one is ignored', () => {
  setTimezone('Asia/Tokyo')
  assert.equal(profileTz(), 'Asia/Tokyo')
  assert.equal(fmtShort('2026-12-26 13:05:00+00:00', { locale: 'de-DE' }), '26.12., 22:05')
  setTimezone('Mars/Base')
  assert.equal(chosenTz(), '')
  assert.equal(profileTz(), automaticTz())
  setTimezone(undefined)
  assert.equal(chosenTz(), '')
})

test('the choice holds UTC and the current value once', () => {
  const zones = timezones('Asia/Kolkata')
  for (const z of ['UTC', 'Asia/Kolkata', 'Europe/Berlin']) assert.equal(zones.filter((x) => x === z).length, 1, z)
})

test('the clock shows the weekday of its zone', () => {
  const date = new Date(Date.UTC(2026, 11, 27, 23, 30))
  assert.match(fmtClock(date, DE), /^Montag.*00:30$/)
  assert.match(fmtClock(date, UTC_EN), /^Sunday.*23:30$/)
})

test('a time close to now is named by its day', () => {
  const t = (key) => ({ 'day.today': 'today', 'day.yesterday': 'yesterday' })[key]
  const now = Date.parse('2026-12-28T12:00:00Z')
  setTimezone('UTC')
  assert.equal(fmtDay('2026-12-28 08:05:00+00:00', t, now), 'today, 08:05')
  assert.equal(fmtDay('2026-12-27 23:05:00+00:00', t, now), 'yesterday, 23:05')
  assert.match(fmtDay('2026-12-20 08:05:00+00:00', t, now), /^\D*\d.*, 08:05$/)
  setTimezone(undefined)
})
