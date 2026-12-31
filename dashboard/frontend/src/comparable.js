import { testOf } from './runtests.js'

// Runs that can be shown next to each other: same test and roles, address, device and load, newest first, starting with the given one.
// A stopped run covers other pages than a complete one, so it is never compared.
export function comparableRuns(runs, run, max = 5) {
  if (run.status === 'cancelled') return [run]
  const device = (r) => (r.kpis && r.kpis.form_factor === 'desktop' ? 'desktop' : 'mobile')
  const load = (r) => {
    const { threads, duration, zone, plan, path } = (r.kpis && r.kpis.params) || {}
    return JSON.stringify([threads, duration, zone, plan, path])
  }
  // A saved test, and whose view of the site it is: the same suite holds many of them.
  const test = (r) => {
    const saved = /^saved:/.test(r.choice || '') ? r.choice : r.suite === 'custom' ? r.test_name || '' : ''
    return JSON.stringify([testOf(r), saved, r.kpis?.crawl?.as || '', r.kpis?.roles?.labels || []])
  }
  const same = (runs || [])
    .filter(
      (r) =>
        r.run_uuid !== run.run_uuid &&
        r.suite === run.suite &&
        r.target === run.target &&
        test(r) === test(run) &&
        device(r) === device(run) &&
        load(r) === load(run) &&
        !r.hidden &&
        r.status !== 'cancelled' &&
        String(r.created_at) < String(run.created_at),
    )
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
  return [run, ...same].slice(0, max)
}
