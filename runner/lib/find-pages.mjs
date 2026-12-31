// Which pages of a public site a run checks: follows links from the start page as a guest, inside the origin only.
// Pages built alike, such as articles or courses, are limited, so a few of them stand for all.
import { normUrl } from './capture.mjs'
import { isAction, isSignIn, isVariantOrFile } from './explore.mjs'
import { excluder } from './page-rules.mjs'
import { isGate, stateOf } from './page-state.mjs'

export const MAX_FOUND = 500 // pages of one run, found and given
// Of pages built alike: three in a short run, a tenth of the pages in a long one.
export const perKind = (most) => Math.max(3, Math.ceil(most / 10))
const MAX_UNOPENED = 100 // links listed that led to no page
const PAUSE_MS = 200
const TRACKING = /^(?:utm_\w+|fbclid|gclid|msclkid|mc_[ce]id)$/i
const LOCALE = /^[a-z]{2}(?:[-_][a-z]{2})?$/i

// Pages of the same kind: the same folder, or the same script with other values.
export function kindOf(url) {
  const u = new URL(url)
  const parts = u.pathname
    .split('/')
    .filter(Boolean)
    .map((p) => (/^\d+$/.test(p) ? '#' : p.toLowerCase()))
  const locale = parts.length > 1 && LOCALE.test(parts[0]) ? parts.shift() : ''
  const keys = [...new Set(u.searchParams.keys())].sort()
  if (!keys.length && parts.length > 1) parts[parts.length - 1] = '*'
  return `${locale}/${parts.join('/')}${keys.length ? '?' + keys.join('&') : ''}`
}

const sameKey = (url) => url.replace(/\/(?=$|\?)/, '')

// A link as the address to check, '' when it must not be followed.
export function linkOf(href, origin) {
  let u
  try {
    u = new URL(normUrl(href))
  } catch {
    return ''
  }
  if (u.protocol === 'http:' && origin === `https://${u.host}`) u.protocol = 'https:'
  if (u.origin !== origin || u.username || u.password) return ''
  for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key)
  const url = u.toString()
  return isAction(url) || isSignIn(url) || isVariantOrFile(url) ? '' : url
}

// given: pages checked anyway, the start page first; most: number of pages with them. Returns { urls: the further pages in the order
// found, similar: number left out because enough of their kind are in, excluded: number left out by the patterns,
// unopened: links that led to no page a guest can see, more: there would have been further pages }. depth: how many links away from the given pages, 0 = any.
export async function findPages({ browser, given, most, depth = 0, exclude = [], deadline = Infinity, stop = null, log, step = () => {}, pauseMs = PAUSE_MS }) {
  const urls = []
  const similar = new Set()
  const excluded = new Set()
  const unopened = { closed: 0, error: 0, links: [] }
  const isExcluded = excluder(exclude)
  const alike = perKind(most)
  const over = () => Date.now() >= deadline || stop?.stopped
  const out = () => ({ urls, similar: similar.size, excluded: excluded.size, unopened, more })
  let more = false
  const seen = new Set(given.map(sameKey))
  if (given.length >= most) return out()
  const { origin } = new URL(given[0])
  const kinds = new Map()
  const count = (url) => kinds.set(kindOf(url), (kinds.get(kindOf(url)) || 0) + 1)
  given.forEach(count)
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false })
  const pause = () =>
    new Promise((resolve) => {
      setTimeout(resolve, pauseMs)
    })
  // closed: asks to sign in or refuses; error: missing, broken or no answer.
  const leftOut = (url, state, status) => {
    unopened[state]++
    if (unopened.links.length < MAX_UNOPENED) unopened.links.push({ url, state, ...(status ? { status } : {}) })
    return ''
  }
  // Where a link leads: the address after redirects, '' when no page a guest can see is there.
  const landing = async (url) => {
    try {
      const resp = await context.request.get(url, { timeout: 15_000, maxRedirects: 5, maxRetries: 1 })
      const type = resp.headers()['content-type'] || ''
      const [status, landed] = [resp.status(), resp.url()]
      await resp.dispose()
      if (new URL(landed).origin !== origin) return '' // another site
      if ([401, 403].includes(status) || isSignIn(landed) || isGate(landed, url)) return leftOut(url, 'closed', status >= 400 ? status : 0)
      if (stateOf(url, status, landed) !== 'open') return leftOut(url, 'error', status)
      return type.includes('html') ? linkOf(landed, origin) : ''
    } catch (e) {
      log(`link not usable ${url}: ${String(e.message).split('\n')[0]}`)
      return leftOut(url, 'error', 0)
    }
  }
  let page
  // The status a page answers with. Tried twice, or one lost connection to the start page would end the search.
  const visit = async (url) => {
    const go = async () => (await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 }))?.status()
    const status = await go().catch(() => 0)
    if (status && status < 500) return status
    await page.close() // the browser's own error page would interrupt the second try
    await pause()
    page = await context.newPage()
    return go()
  }
  try {
    page = await context.newPage()
    const queue = given.map((url) => ({ url, level: 0 }))
    search: for (let i = 0; i < queue.length && !more; i++) {
      if (over()) break
      const { url: from, level } = queue[i]
      if (depth && level >= depth) break // the queue is in the order of the levels
      let links
      step('find', { page: from })
      try {
        const status = await visit(from)
        if (new URL(page.url()).origin !== origin || stateOf(from, status, page.url()) !== 'open') {
          log(`no links from ${from}: answered ${status} at ${page.url()}`)
          continue
        }
        seen.add(sameKey(linkOf(page.url(), origin))) // a start page that leads to /en is that page
        await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {}) // menus built by scripts
        links = await page.$$eval('a[href]', (as) => as.map((a) => a.href))
      } catch (e) {
        log(`no links from ${from}: ${String(e.message).split('\n')[0]}`)
        continue
      }
      for (const href of links) {
        const url = linkOf(href, origin)
        if (!url || seen.has(sameKey(url))) continue
        if (isExcluded(url)) {
          excluded.add(sameKey(url))
          continue
        }
        seen.add(sameKey(url))
        if ((kinds.get(kindOf(url)) || 0) >= alike) {
          similar.add(url)
          continue
        }
        if (given.length + urls.length >= most) {
          more = true
          break search
        }
        if (over()) break search
        const at = await landing(url)
        await pause()
        if (!at || (at !== url && (seen.has(sameKey(at)) || isExcluded(at)))) continue
        seen.add(sameKey(at))
        urls.push(at)
        count(at)
        queue.push({ url: at, level: level + 1 })
      }
    }
  } finally {
    await context.close()
  }
  return out()
}
