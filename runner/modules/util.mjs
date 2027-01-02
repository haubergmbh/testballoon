import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info']

export function countSeverities(findings) {
  const out = Object.fromEntries(SEVERITIES.map((s) => [s, 0]))
  for (const f of findings) out[SEVERITIES.includes(f.severity) ? f.severity : 'info']++
  return out
}

// The single checks of a run, shown one per line; the ingest cuts the list at the same length.
export const MAX_CHECKS = 2000

export function writeResult(outDir, result) {
  if (result.checks) result = { ...result, checks: result.checks.slice(0, MAX_CHECKS) }
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(result))
}

// The browser of this image, as Playwright pins it. {} when Playwright is missing or keeps it elsewhere.
export function browserMeta() {
  try {
    const { browsers } = JSON.parse(readFileSync(new URL('../node_modules/playwright-core/browsers.json', import.meta.url), 'utf8'))
    return { engine: 'Chromium', engine_version: browsers.find((b) => b.name === 'chromium').browserVersion }
  } catch {
    return {}
  }
}

export function httpsUrl(u) {
  try {
    const x = new URL(u)
    return x.protocol === 'https:' && !x.username && !x.password ? x : null
  } catch {
    return null
  }
}

export const MAX_PAGES = 5000

// params.urls: further pages of the target. '' or what is wrong with them.
export function pagesProblem(urls, target) {
  if (urls === undefined) return ''
  const { origin } = new URL(target)
  return Array.isArray(urls) && urls.length <= MAX_PAGES && urls.every((u) => URL.canParse(u) && new URL(u).origin === origin && httpsUrl(u))
    ? ''
    : 'urls must be pages of the target'
}
