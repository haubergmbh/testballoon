import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import Chart from './primitives/Chart.jsx'
import { rankFindings, findingsHeatmap } from '../bind.js'
import { useLang } from '../../i18n.js'

// The findings of the open run, else of the latest one, as a top-N rank and a heatmap by severity.
export default function BreakdownWidget({ opts, ctx }) {
  const { t } = useLang()
  const run = ctx.selected || (ctx.runs && ctx.runs[0])
  const rank = opts && opts.rank
  // Optional explicit heatmap grouping (e.g. security → OWASP).
  const heatmap = opts && opts.heatmap
  const [findings, setFindings] = useState([])
  const runUuid = run && run.run_uuid

  useEffect(() => {
    if ((!rank && !heatmap) || !runUuid) {
      setFindings([])
      return undefined
    }
    let alive = true
    api
      .findings(runUuid, ctx.includeHidden)
      .then((f) => alive && setFindings(Array.isArray(f) ? f : []))
      .catch(() => alive && setFindings([]))
    return () => {
      alive = false
    }
  }, [rank, heatmap, runUuid, ctx.includeHidden, ctx.findingsRev])

  if (!run) return null

  const items = rank ? rankFindings(findings, rank.groupBy, rank.top) : []
  // Hotspot heatmap: top-N group × severity, from the same findings. An explicit
  // `heatmap` config (e.g. security → OWASP×severity) wins; otherwise it falls back to the rank grouping
  // (url/reference). Only worth showing with ≥2 groups (a single-row heatmap says nothing a stat already does)
  // — older runs lacking the typed OWASP field yield no groups ⇒ hidden, so it's backward-compatible.
  const hotCfg = heatmap || (rank ? { groupBy: rank.groupBy, top: rank.top } : null)
  const hot = hotCfg ? findingsHeatmap(findings, hotCfg.groupBy, hotCfg.top || (rank && rank.top)) : null
  const showHot = hot && hot.groups.length >= 2 && hot.cells.length > 0

  return (
    <>
      <div className="row g-3 mb-3">
        {rank && (
          <div className="col-lg-6">
            <div className="sqa-card h-100">
              <div className="sqa-card-header">
                <h2 className="h6 sqa-muted text-uppercase small mb-0">{t(rank.titleKey || 'bd.topRules')}</h2>
              </div>
              <div className="sqa-card-body">
                <Chart kind="barRank" height={230} items={items} title={items.map((i) => `${i.label}: ${i.value}`).join(', ')} />
              </div>
            </div>
          </div>
        )}
      </div>
      {showHot && (
        <div className="sqa-card mb-3">
          <div className="sqa-card-header">
            <h2 className="h6 sqa-muted text-uppercase small mb-0">{t((heatmap && heatmap.titleKey) || 'bd.hotspot')}</h2>
          </div>
          <div className="sqa-card-body">
            <Chart
              kind="heatmap"
              height={Math.max(160, 54 + hot.groups.length * 26)}
              xLabels={hot.severities.map((s) => t('sev.' + s))}
              yLabels={hot.groups}
              cells={hot.cells}
            />
          </div>
        </div>
      )}
    </>
  )
}
