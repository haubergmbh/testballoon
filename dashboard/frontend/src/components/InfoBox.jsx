// Bottom-of-page infobox stating the tool + versions behind the shown report (e.g. "Checked with
// JMeter 5.6.3"; for security also the check-database version). Data comes from each run's
// redacted `tool_meta` (ingest allow-list); when a run predates that field we fall back to the suite's
// tool name without a version. One line per suite present in the current (filtered) view.

import { useLang } from '../i18n.js'
import { sectionLabel } from '../labels.js'
import { sectionOf as groupOf } from '../routes.js' // runs listed in another section count there

const FALLBACK_TOOL = { smoke: 'Playwright', load: 'Apache JMeter', accessibility: 'axe-core', lighthouse: 'Lighthouse' }

function describe(run, section, t) {
  const m = run.tool_meta || {}
  const join = (...v) => v.filter(Boolean).join(' ')
  const parts = [t('info.basedOn', { tool: join(m.tool || FALLBACK_TOOL[section] || t('info.scanner'), m.tool_version) })]
  if (m.checkdb || m.checkdb_version) parts.push(t('info.checkdb', { v: join(m.checkdb, m.checkdb_version) }))
  if (m.engine || m.engine_version) parts.push(t('info.engine', { v: join(m.engine, m.engine_version) }))
  if (!(m.tool_version || m.checkdb_version || m.engine_version)) parts.push(t('info.noVersion'))
  return parts.join(' · ')
}

export default function InfoBox({ runs, suite }) {
  const { t } = useLang()
  // runs are newest-first; keep the most recent run per suite so the versions match the latest report.
  const latestBySuite = new Map()
  for (const r of runs || []) {
    if (!latestBySuite.has(groupOf(r.suite))) latestBySuite.set(groupOf(r.suite), r)
  }
  // A specific product tab → just that suite; "All" → every suite present.
  const suites = suite ? [groupOf(suite)] : [...latestBySuite.keys()]
  const lines = suites.filter((s) => latestBySuite.has(s)).map((s) => ({ suite: s, text: describe(latestBySuite.get(s), s, t) }))

  if (lines.length === 0) return null

  return (
    <div className="sqa-card p-3 mt-3">
      <h2 className="h6 sqa-muted text-uppercase small mb-2">{t('info.aboutReport')}</h2>
      <ul className="list-unstyled mb-0 small">
        {lines.map((l) => (
          <li key={l.suite}>
            <span className="badge text-bg-light me-1">{sectionLabel(t, l.suite)}</span>
            {l.text}
          </li>
        ))}
      </ul>
    </div>
  )
}
