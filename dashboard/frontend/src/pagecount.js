import { targetHost } from './errors.js'

// Pages per run of the checks that follow links. Seconds per page as measured, the search included.
const SECONDS = { lighthouse: 30, accessibility: 10 }
export const DEPTHS = [0, 1, 2, 3, 4, 5] // links away from the start page, 0 = any

export const findsPages = (kind) => Object.hasOwn(SECONDS, kind)
export const pageMinutes = (kind, n) => Math.max(1, Math.ceil((n * SECONDS[kind]) / 60))
// "45 min", from 90 minutes on "2 h".
export const runTime = (kind, n, number = String) => {
  const min = pageMinutes(kind, n)
  return min < 90 ? `${min} min` : `${number(Math.round(min / 30) / 2)} h`
}
export const validCount = (n, most) => Number.isInteger(Number(n)) && Number(n) >= 1 && Number(n) <= most

// A test of the page list with no entered page on the domain of its address; not while the address is still empty.
export const lacksPages = (pages, address) => {
  const host = targetHost(String(address || '').trim())
  return Boolean(host) && !pickable(pages, host).length
}

// The addresses of a list of pages ({url, domain}) that belong to a domain.
export const pickable = (pages, domain) => (pages || []).filter((p) => p.domain === domain).map((p) => p.url)
