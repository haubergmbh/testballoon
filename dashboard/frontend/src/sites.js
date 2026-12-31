import { siteOf } from './site.js'

// The websites to choose from: those with runs, latest first, then the known domains without one, and
// the chosen one in any case. rows: /api/sites, targets: [{ domain, label }]. → [{ site, runs, hidden, last, label }]
export function siteList(rows, targets = [], chosen = '') {
  const label = Object.fromEntries(targets.filter((x) => x.label).map((x) => [siteOf(x.domain), x.label]))
  const list = (rows || []).map((r) => ({ ...r, label: label[r.site] || '' }))
  for (const site of [...targets.map((x) => siteOf(x.domain)), chosen]) {
    if (site && !list.some((r) => r.site === site)) list.push({ site, runs: 0, hidden: 0, last: null, label: label[site] || '' })
  }
  return list
}
