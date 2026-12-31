// Live log of a run: what the test is doing now, as fixed codes that the dashboard puts into words.
// A module appends steps to out/live.ndjson; the runner cleans each line before it leaves, so that no password, token or
// login link does. No imports from npm: the security runner has none.
import { appendFileSync } from 'node:fs'

const TEXT_MAX = 200
const PAGE_MAX = 300
// Query values that only say which page it is. Everything else could be a token.
const PAGE_KEYS = new Set(['id', 'p', 'page_id', 'cat', 'course', 'courseid', 'cmid', 'categoryid', 'section', 'page', 'paged'])
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

// What a module calls: step('page', { page, role, i, of }). The log must never fail a test.
export function stepWriter(file) {
  return (step, about = {}) => {
    try {
      appendFileSync(file, `${JSON.stringify({ step, ...about })}\n`)
    } catch {
      /* disk full: the test goes on without its log */
    }
  }
}

const looksSecret = (part) => UUID.test(part) || (part.match(/[A-Za-z0-9]{16,}/g) || []).some((run) => /\d/.test(run) && /[A-Za-z]/.test(run))

// The path of a page, with the harmless part of its query. '' for what is no address.
export function safePage(url) {
  let u
  try {
    u = new URL(url)
  } catch {
    return ''
  }
  const path = u.pathname
    .split('/')
    .map((part) => (looksSecret(part) ? '…' : part))
    .join('/')
  const all = [...u.searchParams]
  const kept = all.filter(([k, v]) => PAGE_KEYS.has(k) && /^\d{1,10}$/.test(v)).map(([k, v]) => `${k}=${v}`)
  if (kept.length < all.length) kept.push('…')
  return (path + (kept.length ? `?${kept.join('&')}` : '')).slice(0, PAGE_MAX)
}

// Passwords and one-time tokens of a job.
function secretsIn(identity) {
  return [identity, ...(identity?.identities || [])]
    .flatMap((i) => [i?.password, i?.otl_token])
    .filter(Boolean)
    .map(String)
}

function safeText(text, secrets) {
  return secrets
    .reduce((s, secret) => s.split(secret).join('***'), String(text))
    .replace(/https?:\/\/[^\s"'<>]+/g, (url) => safePage(url) || '…')
    .replace(/([?&][\w.-]+=)[^\s&"']+/g, '$1…')
    .split(/(\s+)/)
    .map((word) => (looksSecret(word) ? '…' : word))
    .join('')
    .slice(0, TEXT_MAX)
}

// One line of a module as it may leave the runner, or null.
export function cleanStep(raw, identity) {
  if (typeof raw?.step !== 'string') return null
  const secrets = secretsIn(identity)
  const out = { step: raw.step.slice(0, 32) }
  if (raw.page) out.page = safePage(raw.page)
  for (const key of ['role', 'device', 'title']) if (raw[key]) out[key] = safeText(raw[key], secrets)
  for (const key of ['i', 'of']) if (Number.isInteger(raw[key])) out[key] = raw[key]
  return out
}
