import { sectionOf } from './routes.js'

// i18n key of the section name per run suite / test kind; the internal names stay as stored.
const SECTION_KEY = {
  smoke: 'sec.qa',
  qa: 'sec.qa',
  load: 'sec.performance',
  performance: 'sec.performance',
  perf: 'sec.performance',
  security: 'sec.security',
  accessibility: 'sec.accessibility',
  a11y: 'sec.accessibility',
  lighthouse: 'sec.lighthouse',
  ai: 'trig.kindAi',
}

// Name of the section a suite is listed in, same as in the menu.
export function sectionLabel(t, suite) {
  const section = sectionOf(suite)
  return Object.hasOwn(SECTION_KEY, section) ? t(SECTION_KEY[section]) : suite
}

// What started a run: manual, scheduled, event:<name> or webhook:<name>.
const ORIGINS = ['manual', 'scheduled', 'event', 'webhook']

export function originLabel(t, origin) {
  const [kind, ...name] = String(origin || 'manual').split(':')
  if (!ORIGINS.includes(kind)) return origin
  return [t('origin.' + kind), name.join(':')].filter(Boolean).join(': ')
}
