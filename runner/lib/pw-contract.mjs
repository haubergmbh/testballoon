// Reads the JSON report of Playwright. If a new version changes its format, the run must fail instead of passing with 0 tests.
// Without a browser, so that the tests need none.

// Walk the nested Playwright report tree (suites → suites → specs → tests) into a flat list of tests.
export function collectTests(node) {
  const out = []
  if (!node) return out
  for (const spec of node.specs || []) {
    for (const t of spec.tests || []) out.push(t)
  }
  for (const child of node.suites || []) {
    out.push(...collectTests(child))
  }
  return out
}

// The numbers that decide the verdict: all of them must be there, else the run fails.
export function schemaOkForReport(report) {
  const stats = (report && report.stats) || {}
  return ['expected', 'unexpected', 'skipped', 'duration'].every((k) => typeof stats[k] === 'number')
}

// Playwright's self-reported version (schema-guard) or null when config.version is gone.
export function playwrightVersion(report) {
  return report && report.config && typeof report.config.version === 'string' ? report.config.version : null
}

// Derive pass/fail/skip/duration from the report stats. A FLAKY test (failed then passed on retry) lands in
// stats.flaky, NOT stats.expected — but it is a PASS (Playwright exits 0), so count it as passed, else a
// purely-flaky run reads as 0 passed → wrongly failed (the whole point of retries).
export function deriveStats(report) {
  const stats = (report && report.stats) || {}
  const n = (v) => Math.max(0, Math.floor(v || 0))
  return {
    passed: n(stats.expected) + n(stats.flaky),
    failed: n(stats.unexpected),
    skipped: n(stats.skipped),
    duration: n(stats.duration),
  }
}
