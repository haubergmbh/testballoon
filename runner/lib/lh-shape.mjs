// Reads the result of Lighthouse: scores, measured values, target values. If a new version changes its format,
// the run must fail instead of looking fine. Without a browser, so that the tests need none.

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info']

// The categories we ever report. `accessibility` is DELIBERATELY absent — axe-core / the `accessibility`
// test kind stays the one authoritative a11y source. Callers must reject it in config.
// `pwa` is gone since Lighthouse 12 and an error since 13; saved settings may still name it, callers drop it.
export const LH_CATEGORIES = ['performance', 'seo', 'best-practices']

// Core-Web-Vitals / lab metrics we surface as KPIs, mapped to the Lighthouse audit id that carries the
// numericValue (milliseconds, except cls which is unitless). Budget keys mirror these.
export const CWV_AUDITS = {
  lcp_ms: 'largest-contentful-paint',
  cls: 'cumulative-layout-shift',
  tbt_ms: 'total-blocking-time',
  fcp_ms: 'first-contentful-paint',
  si_ms: 'speed-index',
}

// Lighthouse's self-reported version (schema-guard) or null when the field we read is absent.
export function lhVersion(lhr) {
  return lhr && typeof lhr.lighthouseVersion === 'string' ? lhr.lighthouseVersion : null
}

// Schema-guard: the shapes we depend on are the `categories` and `audits` objects. Their absence =
// upstream format drift → the run must fail, not read as a clean all-green.
export function lhShapeOk(lhr) {
  return !!lhr && typeof lhr.categories === 'object' && lhr.categories !== null && typeof lhr.audits === 'object' && lhr.audits !== null
}

// Lighthouse returns a report without scores when it could not audit the page (HTTP error, blank page,
// timeout). Such a run must not pass. Returns the finding, or null when the page was audited.
export function pageErrorFinding(lhr, url) {
  const code = lhr && lhr.runtimeError && lhr.runtimeError.code
  if (!code || code === 'NO_ERROR') return null
  return {
    tool: 'lighthouse',
    severity: 'high',
    name: 'Page could not be audited',
    url,
    reference: `error:${code}`,
    detail: String(lhr.runtimeError.message || code).slice(0, 1000),
  }
}

// Category scores as 0–100 integers (Lighthouse reports 0..1 or null when a category was not run).
// Only the requested categories (never accessibility) are returned.
export function extractScores(lhr, categories = LH_CATEGORIES) {
  const out = {}
  const cats = (lhr && lhr.categories) || {}
  for (const id of categories) {
    if (id === 'accessibility') continue // hard guard — never surfaced here
    const c = cats[id]
    out[id] = c && typeof c.score === 'number' ? Math.round(c.score * 100) : null
  }
  return out
}

// What each score is made of, so the dashboard can work it out again without a hidden finding:
// { seo: { weight, points, audits: { 'meta-description': [weight, score] } } }, only audits that cost points.
export function scoreParts(lhr, categories = LH_CATEGORIES) {
  const out = {}
  for (const id of categories) {
    const c = lhr && lhr.categories && lhr.categories[id]
    if (id === 'accessibility' || !c || typeof c.score !== 'number') continue
    const part = { weight: 0, points: 0, audits: {} }
    for (const { id: audit, weight } of c.auditRefs || []) {
      const score = lhr.audits[audit] && lhr.audits[audit].score
      if (!(weight > 0) || typeof score !== 'number') continue
      part.weight += weight
      part.points += weight * score
      if (score < 1) part.audits[audit] = [weight, score]
    }
    if (part.weight) out[id] = part
  }
  return out
}

// Core-Web-Vitals numeric values keyed by budget-key (ms, cls unitless). null when the audit is absent.
export function extractCWV(lhr) {
  const audits = (lhr && lhr.audits) || {}
  const out = {}
  for (const [key, auditId] of Object.entries(CWV_AUDITS)) {
    const a = audits[auditId]
    out[key] = a && typeof a.numericValue === 'number' ? Math.round(a.numericValue * (key === 'cls' ? 1000 : 1)) / (key === 'cls' ? 1000 : 1) : null
  }
  return out
}

const SCORE_KEYS = new Set(LH_CATEGORIES)
const CWV_KEYS = new Set(Object.keys(CWV_AUDITS))

// Evaluate configured budgets against the extracted scores/CWV → violation findings (tool='lighthouse').
// Score budgets are MINIMUMS (actual < budget ⇒ violation); CWV budgets are MAXIMUMS (actual > budget ⇒
// violation). Severity by distance: grossly missed ⇒ high, near-miss ⇒ medium. A null
// budget means "record-only, no gate" for that key. Returns [] when budgets is empty/absent.
export function evaluateBudgets(scores, cwv, budgets, url) {
  const out = []
  const b = budgets || {}
  for (const [key, budget] of Object.entries(b)) {
    if (budget === null || budget === undefined) continue
    if (SCORE_KEYS.has(key)) {
      const actual = scores[key]
      if (actual === null || actual === undefined) continue
      if (actual < budget) {
        const severity = actual < budget - 20 ? 'high' : 'medium'
        out.push({
          tool: 'lighthouse',
          severity,
          name: `${key} score below budget`,
          url,
          reference: `score:${key}`,
          detail: `${key} score ${actual} < budget ${budget}`,
        })
      }
    } else if (CWV_KEYS.has(key)) {
      const actual = cwv[key]
      if (actual === null || actual === undefined) continue
      if (actual > budget) {
        const severity = actual > budget * 1.5 ? 'high' : 'medium'
        const unit = key === 'cls' ? '' : 'ms'
        out.push({
          tool: 'lighthouse',
          severity,
          name: `${key} over budget`,
          url,
          reference: `metric:${key}`,
          detail: `${key} ${actual}${unit} > budget ${budget}${unit}`,
        })
      }
    }
    // unknown budget keys are ignored (server-side validator is the gate; be lenient here)
  }
  return out
}

// Audits that outweigh any score (page not listed, not encrypted). Never cut off by the cap.
const BLOCKERS = new Set(['is-crawlable', 'http-status-code', 'is-on-https'])

const MAX_PLACES = 3
const MAX_PLACE_LENGTH = 200

// Query strings and field values can carry tokens or personal data, so they never reach the register.
function cleanPlace(text) {
  return String(text)
    .replace(/\s+/g, ' ')
    .replace(/\bvalue=("[^"]*"|'[^']*'|[^\s>]+)/gi, 'value=""')
    .replace(/\/\/[^/\s"'@]*@/g, '//')
    .replace(/[?#][^\s"'<>)]*/g, '')
    .trim()
    .slice(0, MAX_PLACE_LENGTH)
}

// Up to three places of an audit: the HTML snippet, else the file address.
export function auditPlaces(details) {
  const places = new Set()
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 6 || places.size >= MAX_PLACES) return
    const snippet = [node, node.node, node.source].map((n) => n && n.snippet).find((s) => typeof s === 'string' && s)
    const address = [node.url, node.source, node.source && node.source.url].find((s) => typeof s === 'string' && /^(https?:|x-robots-tag)/i.test(s))
    const place = cleanPlace(snippet || address || '')
    if (place) {
      places.add(place)
      return
    }
    for (const child of [node.items, node.value].flat()) visit(child, depth + 1)
  }
  visit(details, 0)
  return [...places]
}

// Failing audits / opportunities (score < 0.9) → low/info findings with the savings in the detail. Capped
// and sorted by savings so a weak page does not flood the register. Metric/CWV audits are excluded (they
// are surfaced as KPIs, not findings).
export function opportunityFindings(lhr, url, cap = 25) {
  const audits = (lhr && lhr.audits) || {}
  const metricIds = new Set(Object.values(CWV_AUDITS))
  const rows = []
  for (const [id, a] of Object.entries(audits)) {
    if (!a || metricIds.has(id)) continue
    if (typeof a.score !== 'number' || a.score >= 0.9) continue
    const savingsMs = a.details && typeof a.details.overallSavingsMs === 'number' ? a.details.overallSavingsMs : 0
    const savingsBytes = a.details && typeof a.details.overallSavingsBytes === 'number' ? a.details.overallSavingsBytes : 0
    const bits = []
    if (savingsMs) bits.push(`~${Math.round(savingsMs)}ms`)
    if (savingsBytes) bits.push(`~${Math.round(savingsBytes / 1024)}KB`)
    rows.push({
      tool: 'lighthouse',
      severity: a.score < 0.5 ? 'low' : 'info',
      name: a.title || id,
      url,
      reference: `audit:${id}`,
      detail: [`${a.title || id}${bits.length ? ` (save ${bits.join(', ')})` : ''}`.trim(), ...auditPlaces(a.details).map((place) => `At: ${place}`)].join(
        '\n',
      ),
      _sort: BLOCKERS.has(id) ? Infinity : savingsMs + savingsBytes,
    })
  }
  rows.sort((x, y) => (y._sort === x._sort ? 0 : y._sort - x._sort))
  return rows.slice(0, cap).map(({ _sort, ...f }) => f)
}

// Count findings into the shared severity buckets.
export function countSeverities(findings) {
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, 0]))
  for (const f of findings) if (counts[f.severity] !== undefined) counts[f.severity]++
  return counts
}
