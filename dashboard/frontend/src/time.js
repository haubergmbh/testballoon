// Times of the dashboard, written out in the language and time zone of the user. The time zone chosen in the
// settings wins, then the one a control plugin hands over (cookie sqa_tz), then the browser.
//
// A time without an offset has an unknown zone. It is shown as it is and flagged, never guessed.

import { browserLanguages, installed, localeFor, storedLanguage } from './langs.js'

export { localeFor }

// True when the string ends in a UTC offset (±HH:MM / ±HHMM) or a trailing Z.
export function hasOffset(s) {
  return /(?:[+-]\d{2}:?\d{2}|Z)$/.test(String(s || '').trim())
}

// Normalise the server "YYYY-MM-DD HH:MM:SS…" form to ISO 8601 (space → 'T') so Date can parse it.
export function toIso(s) {
  return String(s || '')
    .trim()
    .replace(' ', 'T')
}

// Parse into { date: Date|null, zoneKnown: bool, raw }. zoneKnown=false means the source carried no offset.
export function parseTs(s) {
  const raw = String(s || '').trim()
  if (!raw) return { date: null, zoneKnown: true, raw: '' }
  // Some lists send Unix seconds; an epoch is absolute, so its zone is known.
  if (/^\d{9,11}$/.test(raw)) return { date: new Date(Number(raw) * 1000), zoneKnown: true, raw }
  const zoneKnown = hasOffset(raw)
  const d = new Date(toIso(raw))
  return { date: isNaN(d.getTime()) ? null : d, zoneKnown, raw }
}

// Read a non-HttpOnly cookie value (sqa_lang / sqa_tz are set readable on purpose). '' when absent/unavailable.
function readCookie(name) {
  try {
    const m = String(typeof document !== 'undefined' ? document.cookie : '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'))
    return m ? decodeURIComponent(m[1]) : ''
  } catch {
    return ''
  }
}

// The locale to format in: the ACTIVE dashboard language wins (localStorage `sqa.lang`, which the LangSwitch
// flips), then the language cookie of a control plugin, then the browser, so dates match the surrounding UI text.
export const profileLocale = () => localeFor(installed([storedLanguage(), readCookie('sqa_lang'), ...browserLanguages()]))

// The zone chosen in the general settings (from /api/config), '' = automatic. A name this browser does not know is ignored.
let chosen = ''
export function setTimezone(name) {
  try {
    if (name) new Intl.DateTimeFormat('en', { timeZone: name })
    chosen = name || ''
  } catch {
    chosen = ''
  }
}

export const chosenTz = () => chosen

// The zone of all times shown here: the chosen one, else the automatic one.
export const profileTz = () => chosen || automaticTz()

// Zone names for a choice; the current value is always among them.
export function timezones(current = '') {
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [automaticTz()]
  return [...new Set([...known, 'UTC', current].filter(Boolean))].sort()
}

// The time zone handed over at sign-in (IANA name like "Europe/Berlin", from the `sqa_tz` cookie); falls back
// to the browser timezone when the profile carries none. undefined ⇒ Intl uses the runtime default.
export function automaticTz() {
  const tz = readCookie('sqa_tz')
  if (tz) return tz
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

// { date: '29. September 2026', time: '07:50', unknownZone: bool }, both in the profile locale + timezone.
// When the source carries no offset we echo its wall-clock parts (formatted as UTC so the numbers are shown
// exactly as delivered) and set unknownZone=true — never inventing a zone. `timeZone`/`locale` are injectable.
export function fmtParts(s, { timeZone, locale, dateStyle = 'long' } = {}) {
  const { date, zoneKnown, raw } = parseTs(s)
  if (!raw) return { date: '—', time: '', unknownZone: false }
  const loc = locale || profileLocale()
  if (!zoneKnown || !date) {
    const m = raw.replace('T', ' ').match(/^(\d{4})-(\d{2})-(\d{2})[ ](\d{2}):(\d{2})(?::(\d{2}))?/)
    if (m) {
      const wall = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)))
      return {
        date: new Intl.DateTimeFormat(loc, { timeZone: 'UTC', dateStyle }).format(wall),
        time: new Intl.DateTimeFormat(loc, { timeZone: 'UTC', timeStyle: 'short' }).format(wall),
        unknownZone: true,
      }
    }
    return { date: raw, time: '', unknownZone: true }
  }
  const tz = timeZone || profileTz()
  return {
    date: new Intl.DateTimeFormat(loc, { timeZone: tz, dateStyle }).format(date),
    time: new Intl.DateTimeFormat(loc, { timeZone: tz, timeStyle: 'short' }).format(date),
    unknownZone: false,
  }
}

// Like fmtParts with a short date ("29.09.2026"), for table cells.
export function fmtCell(s, opts = {}) {
  return fmtParts(s, { ...opts, dateStyle: 'medium' })
}

// "29. September 2026, 07:50" / "29 September 2026 at 07:50" — the natural combined written form used in run
// detail, charts, CSV and the queue. Falls back to the parts echo (joined) on an unknown source zone.
export function fmtDateTime(s, opts = {}) {
  const { date, zoneKnown, raw } = parseTs(s)
  if (!raw) return '—'
  if (!zoneKnown || !date) {
    const p = fmtParts(s, opts)
    return p.time ? `${p.date}, ${p.time}` : p.date
  }
  const loc = opts.locale || profileLocale()
  const tz = opts.timeZone || profileTz()
  return new Intl.DateTimeFormat(loc, { timeZone: tz, dateStyle: 'long', timeStyle: 'short' }).format(date)
}

// Short form for chart axes, in the same locale and zone as the run list: "26.12., 14:05".
export function fmtShort(s, opts = {}) {
  const { date, zoneKnown } = parseTs(s)
  if (!date) return ''
  const wall = zoneKnown ? date : new Date(toIso(s) + 'Z')
  return new Intl.DateTimeFormat(opts.locale || profileLocale(), {
    timeZone: zoneKnown ? opts.timeZone || profileTz() : 'UTC',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(wall)
}

// Weekday and time of day, for a running clock: "Sonntag, 22:05".
export function fmtClock(date, { timeZone, locale } = {}) {
  return new Intl.DateTimeFormat(locale || profileLocale(), {
    timeZone: timeZone || profileTz(),
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

// Time of day to the second from Unix seconds, for logs: "14:05:09".
export function fmtSecond(seconds, { timeZone } = {}) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: timeZone || profileTz(), timeStyle: 'medium' }).format(new Date(seconds * 1000))
}

// The profile (or given) timezone's short name, e.g. "MEZ"/"MESZ"/"GMT+2" — shown once next to the list so
// the user knows which zone the times are in. Defaults to the profile timezone, like the formatters above.
export function tzLabel(timeZone) {
  try {
    const tz = timeZone || profileTz() || Intl.DateTimeFormat().resolvedOptions().timeZone
    const part = new Intl.DateTimeFormat(profileLocale(), { timeZone: tz, timeZoneName: 'short' })
      .formatToParts(new Date())
      .find((p) => p.type === 'timeZoneName')
    return (part && part.value) || tz
  } catch {
    return timeZone || ''
  }
}

// Human duration from milliseconds: "—" (none), "< 1s", "42s", "3m 5s".
export function fmtDur(ms) {
  if (!ms) return '—'
  if (ms < 1000) return '< 1s'
  const s = Math.round(ms / 1000)
  if (s < 60) return s + 's'
  return Math.floor(s / 60) + 'm ' + (s % 60) + 's'
}

// "heute, 14:05", "gestern, 14:05" or date and time, for places that show how fresh something is. t: texts of the page.
export function fmtDay(s, t, now = Date.now()) {
  const { date, time } = fmtCell(s)
  if (!time) return date
  const day = (ms) => fmtCell(new Date(ms).toISOString()).date
  const name = date === day(now) ? t('day.today') : date === day(now - 86400000) ? t('day.yesterday') : date
  return `${name}, ${time}`
}
