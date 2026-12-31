// Reads the result of axe-core. If a new version changes its format, the run must fail instead of reporting no findings.
// Without a browser, so that the tests need none.

// axe impact → severity of our findings
export const IMPACT = { critical: 'critical', serious: 'high', moderate: 'medium', minor: 'low' }

// The WCAG success-criterion tag(s) (e.g. "wcag143") for a finding reference; falls back to the first few
// raw tags when none look like WCAG criteria.
export function wcagRef(tags) {
  const wcag = (tags || []).filter((t) => /^wcag\d/.test(t))
  return wcag.length ? wcag.join(', ') : (tags || []).slice(0, 3).join(', ')
}

// axe-core's self-reported engine version (schema-guard) or null when the field we read is absent.
export function axeVersion(results) {
  return results && results.testEngine && typeof results.testEngine.version === 'string' ? results.testEngine.version : null
}

// Schema-guard: the ONE shape we depend on is a `violations` array. Its absence = upstream format
// drift → the run must fail, not read as a clean 0-findings green.
export function axeShapeOk(results) {
  return !!results && Array.isArray(results.violations)
}

// Normalise one axe result page into our findings[] (severity-mapped). Caller owns counting/dedup.
export function normaliseViolations(results, url) {
  const out = []
  for (const v of (results && results.violations) || []) {
    const severity = IMPACT[v.impact] || 'info'
    const nodes = v.nodes || []
    const firstTargets = nodes
      .slice(0, 3)
      .map((n) => (Array.isArray(n.target) ? n.target.join(' ') : String(n.target || '')))
      .join(' | ')
    out.push({
      tool: 'axe',
      severity,
      name: v.help || v.id,
      url,
      reference: wcagRef(v.tags),
      detail: `${v.description || ''}${nodes.length ? ` (${nodes.length} element(s): ${firstTargets})` : ''}`.trim(),
    })
  }
  return out
}

// The target itself answered with an error status: axe would check the error page and the run would pass.
// Returns the finding, or null when the page is fine. Crawled pages are not judged.
export function pageErrorFinding(status, url) {
  if (!(status >= 400)) return null
  return {
    tool: 'axe',
    severity: 'high',
    name: 'Page could not be audited',
    url,
    reference: `error:HTTP_${status}`,
    detail: `The page answered with HTTP ${status}.`,
  }
}
