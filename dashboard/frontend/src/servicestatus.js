// Number formats of the status page. Pure, so node can test them.
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

export function fmtBytes(n, locale) {
  let value = n
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toLocaleString(locale, { maximumFractionDigits: value < 10 && unit > 1 ? 1 : 0 })} ${UNITS[unit]}`
}

// The two largest units, e.g. "3 d 4 h".
export function fmtDuration(seconds, t) {
  const [day, hour, minute] = ['dur.day', 'dur.hour', 'dur.minute'].map((key) => t(key))
  const m = Math.floor(seconds / 60)
  if (m < 1) return `< 1 ${minute}`
  if (m < 60) return `${m} ${minute}`
  if (m < 1440) return `${Math.floor(m / 60)} ${hour} ${m % 60} ${minute}`
  return `${Math.floor(m / 1440)} ${day} ${Math.floor((m % 1440) / 60)} ${hour}`
}

// Share of a limit in percent (0–100), null without a limit.
export function share(used, limit) {
  if (typeof used !== 'number' || !limit) return null
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)))
}
