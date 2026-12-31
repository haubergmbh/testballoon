// The `page` of every standard suite also records what goes wrong in the browser: uncaught errors, console messages
// and failed requests of the site. They become findings but never decide pass or fail.
import { test as base, expect } from '@playwright/test'

const CAP = 200
const originOf = (url) => {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

export const test = base.extend({
  page: async ({ page, baseURL }, use, testInfo) => {
    const found = new Map()
    const device = testInfo.project.name
    const thirdParty = (url) => {
      const o = originOf(url)
      return Boolean(o) && o !== originOf(baseURL)
    }
    const add = (tool, severity, name, source, url, reference, detail) => {
      const label = `${device === 'desktop' ? '' : `[${device}] `}${name}${thirdParty(source) ? ' · third-party' : ''}`
      const key = `${tool}|${label}|${url}|${reference}`
      if (!found.has(key) && found.size < CAP) found.set(key, { tool, severity, name: label, url, reference, detail: String(detail).slice(0, 8192) })
    }
    page.on('pageerror', (err) => {
      const stack = String(err?.stack || '')
      const loc = (stack.match(/https?:\/\/[^\s():]+(?::\d+)?[^\s():]*:\d+:\d+/) || [''])[0]
      add('console', 'medium', 'Uncaught JS error', loc, page.url(), loc, stack ? `${err.message}\n${stack}` : err?.message || err)
    })
    page.on('console', (msg) => {
      const warning = msg.type() === 'warning'
      if (!warning && msg.type() !== 'error') return
      const loc = msg.location()
      const ref = loc?.url ? `${loc.url}:${loc.lineNumber ?? 0}:${loc.columnNumber ?? 0}` : ''
      add('console', warning ? 'info' : 'low', warning ? 'Console warning' : 'Console error', loc?.url, page.url(), ref, msg.text())
    })
    page.on('response', (resp) => {
      const status = resp.status()
      const url = resp.url()
      if (status < 400 || thirdParty(url)) return
      add('network', status >= 500 ? 'high' : 'medium', `HTTP ${status}`, url, url, String(status), `${resp.request().method()} ${url} → ${status}`)
    })
    await use(page)
    await new Promise((resolve) => setTimeout(resolve, 300)) // errors thrown just after the last step
    if (found.size) {
      await testInfo.attach('client-findings', { contentType: 'application/json', body: JSON.stringify([...found.values()]) })
    }
  },
})

export { expect }
