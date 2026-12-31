// Which pages are offered. controlOn: signed in through a control (db/dashplugins.py); null = not known yet, then
// everything stays, because the server checks every request anyway.
import { testsSection } from './routes.js'

const SETTINGS_ITEMS = new Set(['settings'])

// Settings page per tool: nav key → run kind. Every page holds the AI prompt of its section.
// With an own runner only some tools have run settings on it.
export const TOOL_SETTINGS = {
  'settings-smoke': 'qa',
  'settings-load': 'performance',
  'settings-security': 'security',
  'settings-accessibility': 'accessibility',
  'settings-lighthouse': 'lighthouse',
}
export const LOCAL_RUN_SETTINGS = new Set(['accessibility', 'lighthouse'])

export function gateToolSettings(sections, { controlOn, localRuns }) {
  const keep = localRuns || controlOn !== false
  return sections.map((s) => {
    const children = (s.children || []).filter((c) => !(TOOL_SETTINGS[c.key] || testsSection(c.key)) || keep)
    return { ...s, children: children.length ? children : undefined }
  })
}

export function gateAccountItems(items, controlOn, localRuns = false) {
  if (controlOn !== false || localRuns) return items
  return items.filter((i) => !SETTINGS_ITEMS.has(i.key))
}

// The runner page exists only where /api/config says runner: true. The domains page: with an own runner, or where a control
// keeps the domains.
export function gateRunner(items, runner, managed = false, controlOn = null) {
  const domains = managed ? controlOn !== false : runner === true
  return items.filter((i) => (i.key !== 'runner' || runner === true) && (i.key !== 'domains' || domains))
}

// Sections whose run button works with the local runner: the load test is a small preview, no area scan.
const LOCAL_RUN_KINDS = new Set(['qa', 'accessibility', 'lighthouse', 'security', 'performance'])
export function canStartRun(kind, { canTrigger, targetUnverified, localRuns }) {
  return localRuns ? LOCAL_RUN_KINDS.has(kind) : Boolean(canTrigger && !targetUnverified)
}

// Text key of the edition from /api/config, '' while unknown. Without a valid license an Enterprise installation says so.
export function editionKey(config) {
  if (!config || !config.edition) return ''
  return `edition.${config.unlicensed ? 'unlicensed' : config.edition}`
}
