// Full-page screenshots of a site: a crawl per device inside the target's origin, with a thumbnail
// and a perceptual hash, so the ingest can compare each page with the previous run. Best effort: a page that fails
// is skipped, and the crawl stops at its deadline so the run can still upload.
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, devices, firefox, webkit } from 'playwright'
import sharp from 'sharp'
import { isAction, isVariantOrFile } from './explore.mjs'
import { excluder } from './page-rules.mjs'
import { isGate } from './page-state.mjs'
import { gotoPatiently, newPatience } from './patience.mjs'

export const DEVICES = {
  desktop: { engine: 'chromium', use: devices['Desktop Chrome'] },
  firefox: { engine: 'firefox', use: devices['Desktop Firefox'] },
  safari: { engine: 'webkit', use: devices['Desktop Safari'] },
  iphone: { engine: 'webkit', use: devices['iPhone 13'] },
  pixel: { engine: 'chromium', use: devices['Pixel 7'] },
}
const ENGINES = { chromium, firefox, webkit }
// The files wait in the container's memory until the upload, so their size ends a run with many pages.
export const MAX_SHOTS = 1000
export const MAX_TOTAL_BYTES = 350 * 1024 * 1024

export function normUrl(u, base) {
  const x = new URL(u, base)
  x.hash = ''
  return x.toString()
}

// Same key as the ingest derives from a page address.
export function groupKey(url, device) {
  let s = String(url).split('#')[0]
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1)
  return device === 'desktop' ? s : `${device}|${s}`
}

// False when a configured query parameter carries a value nobody listed.
export function allowedByDimensions(url, dims) {
  const sp = new URL(url).searchParams
  return (dims || []).every((d) => !sp.has(d.param) || d.values.includes(sp.get(d.param)))
}

// Whether the crawl may follow a link: a page of the site, no file and nothing that ends a session or changes something.
export function followable(url, { origin, scopePrefix = '', dims = [] }) {
  if (new URL(url).origin !== origin || !url.startsWith(scopePrefix) || !allowedByDimensions(url, dims) || isAction(url)) return false
  const plain = new URL(url)
  for (const d of dims) plain.searchParams.delete(d.param) // the language somebody asked for is no mere variant
  return !isVariantOrFile(plain.toString())
}

export async function averageHash(buf) {
  const px = await sharp(buf).grayscale().resize(8, 8, { fit: 'fill' }).raw().toBuffer()
  const mean = px.reduce((a, b) => a + b, 0) / 64
  let hex = ''
  for (let i = 0; i < 64; i += 4) hex += [0, 1, 2, 3].reduce((n, j) => (n << 1) | (px[i + j] >= mean ? 1 : 0), 0).toString(16)
  return hex
}

// opts: target, seeds, deviceKeys, maxUrls, dims, scopePrefix, listOnly, storageState, deadline (ms), outDir, log, budget: shared by several calls of a run.
// parents: page → the page that links to it; keyEnd: added to every key; guard: handler for every request of a page; leaveOut: tells which address gets no picture, also after a redirect; pauseMs: after each page.
// missed: gets {url, device, status} of every page that answered with a server error. A maintenance page is no picture of it.
// listOnly: exactly the given pages. Signed in, following links could end the session or change something.
// have: page|device that already has its picture; the crawl still follows its links. exclude: patterns of page-rules.mjs.
// gated: gets every page that has no picture because it asks to sign in, and a page that leads to another one of the list is not
// photographed twice; without it both are.
// ended: gets why pages are left over: 'limit' (number of pages), 'size' (of the files) or 'time'.
export async function capture(opts) {
  const {
    target,
    deviceKeys,
    maxUrls,
    listOnly = false,
    storageState,
    deadline,
    outDir,
    log,
    step = () => {},
    budget = { shots: 0, bytes: 0 },
    parents = new Map(),
    keyEnd = '',
    guard,
    pauseMs = 0,
    missed = [],
    stop = null,
    leaveOut = () => false,
    patience = newPatience(),
    have = new Set(),
    gated = null,
    ended = new Set(),
  } = opts
  const isExcluded = excluder(opts.exclude)
  const keyOf = (url, device) => groupKey(url, device) + keyEnd
  const scope = { origin: new URL(target).origin, scopePrefix: opts.scopePrefix, dims: opts.dims }
  const seeds = [...new Set([...(listOnly ? [] : [normUrl(target)]), ...(opts.seeds || []).map((u) => normUrl(u, target))])].filter(
    (u) => new URL(u).origin === scope.origin,
  )
  mkdirSync(join(outDir, 'pages'), { recursive: true })
  const shots = []
  const from = { ...budget }
  let part = 0 // the devices share what is left, so the first one does not use it up
  const share = (key, most) => from[key] + ((most - from[key]) * part) / deviceKeys.length
  const full = () => {
    const why = Date.now() >= deadline ? 'time' : budget.shots >= share('shots', MAX_SHOTS) || budget.bytes >= share('bytes', MAX_TOTAL_BYTES) ? 'size' : ''
    if (why && !stop?.stopped) ended.add(why)
    return Boolean(why) || stop?.stopped
  }
  for (const device of deviceKeys) {
    part++
    const { engine, use } = DEVICES[device]
    let browser
    try {
      browser = await ENGINES[engine].launch()
      const context = await browser.newContext({
        ...use,
        ...(device === 'desktop' ? { viewport: { width: 1280, height: 800 } } : {}),
        ...(storageState ? { storageState } : {}),
        reducedMotion: 'reduce',
        ...(guard ? { serviceWorkers: 'block', acceptDownloads: false } : {}),
      })
      if (guard) await context.route('**/*', guard)
      const parent = new Map([...parents].map(([url, from]) => [url, keyOf(from, device)]))
      const queue = [...seeds]
      const queued = new Set(seeds)
      const known = (url) => have.has(`${url}|${device}`)
      let left = maxUrls - [...have].filter((k) => k.endsWith(`|${device}`)).length
      for (const url of queue) {
        // grows while it is walked
        if (left <= 0) {
          if (!known(url)) ended.add('limit')
          break
        }
        if (full()) break
        if (!known(url)) {
          left--
          step('shot', { page: url, device })
        }
        const page = await context.newPage()
        try {
          const resp = await gotoPatiently(page, url, { home: target, patience, deadline, stop, log })
          if (new URL(page.url()).origin !== scope.origin) continue // redirected off-site
          if (leaveOut(page.url())) continue
          if (gated && url !== normUrl(target) && isGate(page.url(), url)) {
            gated.add(url)
            continue
          }
          if (gated && url !== normUrl(target) && page.url() !== url && queued.has(normUrl(page.url()))) continue // leads to a page of the list
          if (resp?.status() >= 500) {
            missed.push({ url, device, status: resp.status() })
            step('error', { page: url, device })
            continue
          }
          await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {})
          if (!known(url)) {
            await page.evaluate(() => document.fonts?.ready.then(() => null)).catch(() => {})
            const png = await page.screenshot({ fullPage: true, animations: 'disabled' })
            const meta = await sharp(png).metadata()
            const thumb = await sharp(png).resize({ width: 400, withoutEnlargement: true }).png().toBuffer()
            const name = `pages/${String(budget.shots).padStart(3, '0')}`
            writeFileSync(join(outDir, `${name}.png`), png)
            writeFileSync(join(outDir, `${name}-thumb.png`), thumb)
            budget.bytes += png.length + thumb.length
            budget.shots++
            shots.push({
              file: `${name}.png`,
              thumb: `${name}-thumb.png`,
              kind: 'page',
              page_url: url,
              group_key: keyOf(url, device),
              width: meta.width,
              height: meta.height,
              sha256: createHash('sha256').update(png).digest('hex'),
              phash: await averageHash(png),
              meta: { parent: parent.get(url) || null, device },
            })
          }
          if (listOnly) continue
          queued.add(normUrl(page.url())) // a start page that leads to /en is that page
          for (const href of await page.$$eval('a[href]', (as) => as.map((a) => a.href))) {
            let next
            try {
              next = normUrl(href)
            } catch {
              continue
            }
            if (queued.has(next) || !followable(next, scope) || isExcluded(next)) continue
            parent.set(next, keyOf(url, device))
            queued.add(next)
            queue.push(next)
          }
        } catch (e) {
          log(`no screenshot of ${url}: ${e.message}`)
        } finally {
          await page.close().catch(() => {})
          if (pauseMs)
            await new Promise((resolve) => {
              setTimeout(resolve, pauseMs)
            })
        }
      }
    } catch (e) {
      log(`screenshots on ${device} stopped: ${e.message}`)
    } finally {
      await browser?.close().catch(() => {})
    }
  }
  return shots
}
