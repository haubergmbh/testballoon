// Basic check (security baseline): the target and the given pages, passive. HTTPS + certificate, HTTP→HTTPS redirect,
// security headers and cookie attributes. No payloads, no crawling; ZAP stays an Enterprise plugin.
import tls from 'node:tls'
import { countSeverities, httpsUrl, pagesProblem, writeResult } from './util.mjs'

const TOOL = 'basecheck'
const DAY = 24 * 3600 * 1000

function validate(params, job) {
  return httpsUrl(job.target_url) ? pagesProblem(params.urls, job.target_url) : 'target must be https'
}

function finding(severity, name, url, detail, reference = '') {
  return { tool: TOOL, severity, name, url, reference, detail }
}

// Pure: header + cookie rules → findings. Exported for the unit tests.
export function headerFindings(url, headers, setCookies) {
  const h = (n) => headers.get(n) || ''
  const out = []
  const hsts = h('strict-transport-security')
  if (!hsts) out.push(finding('medium', 'Strict-Transport-Security missing', url, 'Browsers may connect over plain HTTP.', 'HSTS'))
  else if (!/max-age=(\d+)/i.test(hsts) || Number(/max-age=(\d+)/i.exec(hsts)[1]) < 15552000) {
    out.push(finding('low', 'Strict-Transport-Security max-age below 180 days', url, hsts.slice(0, 200), 'HSTS'))
  }
  const csp = h('content-security-policy')
  if (!csp) out.push(finding('medium', 'Content-Security-Policy missing', url, 'No CSP limits scripts and frames.', 'CSP'))
  if (h('x-content-type-options').toLowerCase() !== 'nosniff') {
    out.push(finding('low', 'X-Content-Type-Options nosniff missing', url, 'MIME sniffing is not disabled.'))
  }
  if (!h('x-frame-options') && !/frame-ancestors/i.test(csp)) {
    out.push(finding('medium', 'Clickjacking protection missing', url, 'Neither X-Frame-Options nor CSP frame-ancestors is set.'))
  }
  if (!h('referrer-policy')) out.push(finding('low', 'Referrer-Policy missing', url, 'The browser default referrer policy applies.'))
  if (!h('permissions-policy')) out.push(finding('info', 'Permissions-Policy missing', url, 'Browser features are not restricted.'))
  for (const c of setCookies) {
    const name = c.split('=', 1)[0].trim().slice(0, 100)
    const attrs = c.toLowerCase()
    if (!/;\s*secure/.test(attrs)) out.push(finding('medium', `Cookie ${name} without Secure`, url, 'Sent over plain HTTP too.'))
    if (!/;\s*httponly/.test(attrs)) out.push(finding('low', `Cookie ${name} without HttpOnly`, url, 'Readable by scripts.'))
    if (!/;\s*samesite=/.test(attrs)) out.push(finding('low', `Cookie ${name} without SameSite`, url, 'Browser default applies.'))
  }
  return out
}

export function certFindings(url, cert, now = Date.now()) {
  if (!cert || !cert.valid_to) return [finding('high', 'Certificate could not be read', url, '')]
  const days = Math.floor((Date.parse(cert.valid_to) - now) / DAY)
  if (days < 14) return [finding('high', 'Certificate expires within 14 days', url, `Days left: ${days}`)]
  if (days < 30) return [finding('medium', 'Certificate expires within 30 days', url, `Days left: ${days}`)]
  return []
}

// What the check looks at, and by which findings a point fails (start of their names).
const RULES = {
  cert: ['Certificate ', 'HTTPS certificate '],
  redirect: ['HTTP does not redirect'],
  hsts: ['Strict-Transport-Security '],
  csp: ['Content-Security-Policy '],
  nosniff: ['X-Content-Type-Options '],
  frame: ['Clickjacking '],
  referrer: ['Referrer-Policy '],
  permissions: ['Permissions-Policy '],
  cookies: ['Cookie '],
}

// Pure: one check per point of the start page and one per further page: [{name, url, state, finds: names of its findings}].
export function checksOf(url, { findings, reachable, cookies, pages }) {
  const own = findings.filter((f) => !pages.some((p) => p.url === f.url))
  const rules = Object.entries(RULES)
    .filter(([name]) => name !== 'cookies' || cookies)
    .map(([name, starts]) => ({
      name,
      url,
      state: reachable || name === 'cert' ? 'ok' : 'skipped',
      finds: [...new Set(own.map((f) => f.name).filter((n) => starts.some((s) => n.startsWith(s))))],
    }))
  return [...rules, ...pages.map((p) => ({ name: 'page', url: p.url, state: p.reachable ? 'ok' : 'failed', finds: p.finds }))]
}

const HOPS = 5

// The answer a visitor ends up with. A start page often only redirects, to the login for example, and a redirect has no
// content to protect. Stays on the website. cookies: those of every step, the last one of a name counts.
export async function finalAnswer(url, get = fetch) {
  const { origin } = new URL(url)
  const signal = AbortSignal.timeout(20_000)
  const cookies = new Map()
  let at = url
  for (let hop = 0; ; hop++) {
    const res = await get(at, { redirect: 'manual', signal })
    for (const c of res.headers.getSetCookie()) cookies.set(c.split('=', 1)[0].trim(), c)
    const location = res.status >= 300 && res.status < 400 && res.headers.get('location')
    const to = location && URL.parse(location, at)
    if (!to || to.origin !== origin || hop === HOPS) return { headers: res.headers, cookies: [...cookies.values()] }
    await res.body?.cancel()
    at = to.href
  }
}

function peerCert(host) {
  return new Promise((resolve) => {
    const sock = tls.connect({ host, port: 443, servername: host, timeout: 15_000 }, () => {
      const cert = sock.getPeerCertificate()
      sock.end()
      resolve(sock.authorized ? cert : null)
    })
    sock.on('error', () => resolve(null))
    sock.on('timeout', () => {
      sock.destroy()
      resolve(null)
    })
  })
}

async function run({ job, outDir, log, step = () => {} }) {
  const start = Date.now()
  const url = job.target_url
  const host = new URL(url).hostname
  const findings = []
  let reachable = false
  const more = [...new Set(job.params.urls || [])].filter((page) => page !== url)
  let cookies = false
  const pages = []
  step('certificate')
  const cert = await peerCert(host)
  if (!cert) findings.push(finding('critical', 'HTTPS certificate not trusted', url, 'TLS handshake failed or the certificate is invalid.'))
  else findings.push(...certFindings(url, cert))
  step('page', { page: url, i: 1, of: more.length + 1 })
  try {
    const answer = await finalAnswer(url)
    reachable = true
    cookies = answer.cookies.length > 0
    findings.push(...headerFindings(url, answer.headers, answer.cookies))
  } catch (e) {
    log(`https fetch failed: ${e.message}`)
    step('error', { page: url })
  }
  // Most rules fail everywhere for the same reason, so a further page only adds what no page before it had.
  const seen = new Set(findings.map((f) => f.name))
  for (const [i, page] of more.entries()) {
    step('page', { page, i: i + 2, of: more.length + 1 })
    try {
      const answer = await finalAnswer(page)
      const own = headerFindings(page, answer.headers, answer.cookies)
      pages.push({ url: page, reachable: true, finds: own.map((f) => f.name) })
      for (const f of own) {
        if (!seen.has(f.name)) findings.push(f)
        seen.add(f.name)
      }
    } catch (e) {
      log(`https fetch failed for ${page}: ${e.message}`)
      step('error', { page })
      pages.push({ url: page, reachable: false, finds: ['Page not reachable'] })
      findings.push(finding('medium', 'Page not reachable', page, 'The page did not answer within 20 seconds.'))
    }
  }
  step('redirect')
  try {
    const plain = new URL(url)
    plain.protocol = 'http:'
    const res = await fetch(plain, { redirect: 'manual', signal: AbortSignal.timeout(20_000) })
    const loc = res.headers.get('location') || ''
    if (!(res.status >= 300 && res.status < 400 && loc.startsWith('https://'))) {
      findings.push(finding('medium', 'HTTP does not redirect to HTTPS', plain.toString(), `Status ${res.status}`))
    }
  } catch {
    // port 80 closed is fine
  }
  const counts = countSeverities(findings)
  writeResult(outDir, {
    suite: 'basecheck',
    stage: 'security',
    passed: reachable ? 1 : 0,
    failed: reachable ? counts.critical + counts.high + counts.medium : 1,
    skipped: 0,
    duration_ms: Date.now() - start,
    artifact_keys: [],
    findings,
    checks: checksOf(url, { findings, reachable, cookies, pages }),
    severity_counts: counts,
    tool_versions: { basecheck: '1' },
    schema_ok: reachable,
  })
}

export default { validate, run }
