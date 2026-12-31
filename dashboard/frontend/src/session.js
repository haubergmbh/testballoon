import { installed } from './langs.js'

// Session expiry. The server clears the cookies, validates and remembers the page, and shows the
// login page with the reason.
export function expiredUrl(pathname, lang) {
  return '/logout?expired=1&lang=' + (installed([lang]) || 'en') + '&return=' + encodeURIComponent(pathname)
}

// setTimeout overflows above 2^31-1 ms and would fire at once.
export function checkDelay(seconds) {
  return Math.min((Number(seconds) + 1) * 1000, 2147483647)
}

// Calls renew() on user activity, at most once per interval.
export const RENEW_EVERY_MS = 10 * 60 * 1000
export function createRenewer(renew, now = Date.now) {
  let last = now()
  return () => {
    if (now() - last < RENEW_EVERY_MS) return
    last = now()
    renew()
  }
}
