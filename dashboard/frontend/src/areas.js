// The six areas and their icons. The colours are in styles.css ([data-area]).
import { sectionOf } from './routes.js'

export const AREA_ICONS = {
  smoke: 'bi-check2-circle',
  load: 'bi-speedometer2',
  security: 'bi-shield-check',
  accessibility: 'bi-universal-access',
  lighthouse: 'bi-lightning-charge',
  monitoring: 'bi-heart-pulse',
}
const KINDS = { qa: 'smoke', performance: 'load', perf: 'load', a11y: 'accessibility' }

// Area of a run suite, a test kind or a view ('' = none). Views below an area: compare-load, settings-load, monitoring-moodle.
export function areaOf(name) {
  const base = String(name || '')
    .replace(/^(compare|settings|tests|reports)-/, '')
    .replace(/^monitoring-.*/, 'monitoring')
  const area = Object.hasOwn(KINDS, base) ? KINDS[base] : sectionOf(base)
  return Object.hasOwn(AREA_ICONS, area) ? area : ''
}
