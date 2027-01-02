// Default values of the run settings: used where nothing is stored and by "Reset to defaults". The numbers match
// shape() in db/configlib.py. No React, unit-tested in test/settingsdefaults.test.mjs.
import { LOAD_BOUNDS } from './loadtest.js'

export const LH_SCORES = ['performance', 'seo', 'best-practices']

const COMMON = { target_path: '/', zone: '' }
const DEFAULTS = {
  qa: { ...COMMON, preset: 'generic', role: '', crawler_urls: [], schedule: 'off', schedule_time: '' },
  performance: { target_path: '/', threads: 10, rampup: 10, duration: 300 },
  security: { ...COMMON, preset: 'baseline' },
  accessibility: { ...COMMON, preset: 'wcag21aa', max_pages: 20, max_depth: 0 },
  lighthouse: { ...COMMON, max_pages: 10, max_depth: 0, form_factor: 'mobile', categories: LH_SCORES, budgets: {} },
}

export const hasDefaults = (kind) => kind in DEFAULTS

export const defaultsFor = (kind) => structuredClone(DEFAULTS[kind] || {})

// The settings of a kind that have a default: no login data, no target, no old schedule (no longer in the form). This is what a settings profile holds.
export function settingsOf(kind, config) {
  const out = Object.fromEntries(
    Object.keys(DEFAULTS[kind] || {})
      .filter((key) => !key.startsWith('schedule'))
      .map((key) => [key, (config || {})[key]]),
  )
  // The form keeps the addresses as text while they are edited.
  if (typeof out.crawler_urls === 'string')
    out.crawler_urls = out.crawler_urls
      .split('\n')
      .map((u) => u.trim())
      .filter(Boolean)
  return out
}

// config with the given settings, gaps and a removed zone filled with defaults; everything else in config stays.
export function applySettings(kind, config, settings, meta = {}) {
  return { ...(config || {}), ...settingsOf(kind, withDefaults(kind, settings, meta)) }
}

// Stored settings with every gap filled, so a page never opens with an empty or invalid choice.
export function withDefaults(kind, config, meta = {}) {
  const d = defaultsFor(kind)
  const c = { ...(config || {}) }
  for (const [key, value] of Object.entries(d)) if (c[key] == null || c[key] === '') c[key] = value
  const zones = meta.zones || []
  if (d.zone != null && c.zone && zones.length && !zones.some((z) => z.uuid === c.zone)) c.zone = d.zone // the zone is gone
  if (kind === 'security') c.preset = 'baseline'
  // Settings stored before there was a minimum.
  if (kind === 'performance') for (const key of ['threads', 'duration']) c[key] = Math.max(LOAD_BOUNDS[key][0], Number(c[key]) || 0)
  if (kind === 'lighthouse') {
    // An empty stored list means "all"; 'pwa' in old settings is dropped.
    const kept = Array.isArray(c.categories) ? c.categories.filter((x) => LH_SCORES.includes(x)) : []
    c.categories = kept.length ? kept : d.categories
    if (typeof c.budgets !== 'object' || Array.isArray(c.budgets)) c.budgets = {}
  }
  return c
}

// The form after "Reset to defaults". Login data stays: it is not a setting with a default.
export function resetConfig(kind, config) {
  return { ...(config || {}), ...defaultsFor(kind) }
}
