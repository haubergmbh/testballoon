// Sections in navigation order with the key of their result model (resultsections.js), and the run that speaks for each.
import { sectionOf } from './routes.js'

export const SECTION_KEYS = { smoke: 'qa', load: 'load', security: 'security', accessibility: 'a11y', lighthouse: 'seo' }

// {section: newest visible run}; sections without a run are missing.
export function latestBySection(runs) {
  const out = {}
  for (const r of runs || []) {
    const section = sectionOf(r.suite)
    if (r.hidden || !r.run_uuid || !Object.hasOwn(SECTION_KEYS, section)) continue
    if (!out[section] || String(r.created_at) > String(out[section].created_at)) out[section] = r
  }
  return out
}
