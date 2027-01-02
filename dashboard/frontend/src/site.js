import { targetHost } from './errors.js'

// What a run was started against. A load test stores only the site as its target, so its path is added here.
export function runAddress(run) {
  const target = String((run && run.target) || '')
  const params = (run && run.kpis && run.kpis.params) || {}
  if (!target || params.plan || !params.path) return target
  const m = /^((?:https?:\/\/)?[^/?#]+)/i.exec(target)
  return m ? m[1] + params.path : target
}

// The host of a target. Runs store URLs with or without scheme and path; the filter works per site
// (same cut as site_of() in server.py).
export function siteOf(target) {
  const m = /^(?:https?:\/\/)?([^/?#]+)/i.exec(String(target || ''))
  return m ? m[1].toLowerCase() : ''
}

// The address when it says more than its domain, '' for the start page: for a line below the domain.
export const beyondSite = (address) => (/^(https?:\/\/)?[^/?#]*\/?$/.test(address || '') ? '' : address)

// The website a saved test belongs to: where it starts, else its target. '' = it names none and fits every website (same as speclib.py).
export const testSite = (test) => targetHost(test.address) || targetHost(test.target)

export const fitsSite = (test, site) => !site || ['', site].includes(testSite(test))
