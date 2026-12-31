// What a visitor got to see: open, closed (asked to sign in or to enrol, or refused) or error.
const GATE = /\/login\/|\/enrol\/index\.php|wp-login\.php/

export const isGate = (landed, url) => GATE.test(landed) && !GATE.test(url)

export function stateOf(url, status, landed) {
  if (!status || status >= 500) return 'error'
  return status >= 400 || isGate(landed, url) ? 'closed' : 'open'
}
