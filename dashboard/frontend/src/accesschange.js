// The cards of the settings load on their own. A changed test account or pairing also changes what "Pages for the tests" offers.
const EVENT = 'tb-access-changed'

export const accessChanged = () => window.dispatchEvent(new Event(EVENT))

export function onAccessChange(fn) {
  window.addEventListener(EVENT, fn)
  return () => window.removeEventListener(EVENT, fn)
}
