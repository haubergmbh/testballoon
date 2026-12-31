import { useLang, fmtDateTime } from '../i18n.js'
import { inLanguage } from '../texts.js'
import { sectionLabel } from '../labels.js'
import { sectionOf } from '../routes.js'
import { fmtShort } from '../time.js'
import { fmtDur } from './RunsTable.jsx'
import { canIn } from '../access.js'
import { SECTION_KEYS, latestBySection } from '../sectionlights.js'
import QuickStart from './QuickStart.jsx'
import EChart from './EChart.jsx'
import AreaTile, { Tiles } from './AreaTile.jsx'
import MonitorTile from './MonitorTile.jsx'
import { PluginSlot } from './PluginView.jsx'
import QueueOverview from './QueueOverview.jsx'
import { EngineStat, Stat, SystemStat } from './OverviewStats.jsx'

// The "Overview" tab: high-level stats across the active products + an announcements
// box (news feed) + a runtime chart, instead of the per-product run list.

export default function Overview({
  runs = [],
  news = [],
  managed = false,
  targetUuid = '',
  targetUnverified = false,
  onStartSuite = null,
  onNeedDomain = null, // no proven domain yet: says so instead of starting
  onOpen,
  onRunsChanged,
  readOnly = false,
  access = null,
  known = true, // the rights of the account are loaded
  onEngineSetup = null,
  domains = null, // the proven ones, null = not known
  onOpenDomains = null, // null = the account may not confirm one
  onOpenPairing = null,
  lost = false,
}) {
  const { t, lang } = useLang()
  const total = runs.length
  const bySection = {}
  let totalDur = 0
  for (const r of runs) {
    const section = sectionOf(r.suite)
    bySection[section] = (bySection[section] || 0) + 1
    totalDur += r.duration_ms || 0
  }
  const latest = latestBySection(runs)
  const asc = [...runs].reverse()
  const option = {
    grid: { top: 24, right: 12, bottom: 48, left: 48 },
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: asc.map((r) => fmtShort(r.created_at)), axisLabel: { fontSize: 10, rotate: 35 } },
    yAxis: { type: 'value', name: 's' },
    series: [{ type: 'bar', name: t('ov.runtime'), data: asc.map((r) => Math.round((r.duration_ms || 0) / 1000)), itemStyle: { color: 'var(--tb-primary)' } }],
  }
  const productsNote =
    Object.entries(bySection)
      .map(([s, c]) => `${sectionLabel(t, s)}: ${c}`)
      .join(' · ') || '—'

  return (
    <div>
      {lost && (
        <div className="alert alert-warning py-2" role="alert">
          {t('ov.noPage')}
        </div>
      )}
      {domains && onOpenDomains && <QuickStart done={domains.length > 0} onOpenDomains={onOpenDomains} onOpenPairing={onOpenPairing} />}
      {total > 0 && (
        <Tiles hint={t('ov.sectionsHint')}>
          {Object.keys(SECTION_KEYS)
            .filter((s) => canIn(access, s))
            .map((section) => (
              <AreaTile key={section} section={section} run={latest[section]} onOpen={onOpen} />
            ))}
          {canIn(access, 'monitoring') && <MonitorTile onOpen={onOpen} />}
        </Tiles>
      )}
      {total === 0 && canIn(access, 'monitoring') && <MonitorTile onOpen={onOpen} alone />}
      <QueueOverview runs={runs} onFinished={onRunsChanged} onOpen={onOpen} access={access} />
      {known && <PluginSlot name="overview" readOnly={readOnly} access={access} />}
      {/* The whole suite on the own runner; the dialog asks for the address. */}
      {onStartSuite && (
        <div className="sqa-card mb-3">
          <div className="sqa-card-body d-flex flex-wrap align-items-center gap-3">
            <div className="flex-grow-1">
              <h2 className="h6 mb-1">{t('ov.suiteTitle')}</h2>
              <div className="small sqa-muted">{t('ov.suiteLocal')}</div>
            </div>
            <button type="button" className="btn btn-primary" aria-disabled={onNeedDomain ? true : undefined} onClick={onNeedDomain || onStartSuite}>
              {t('ov.suiteStart')}
            </button>
          </div>
        </div>
      )}
      <PluginSlot name="overview-start" access={access} targetUuid={targetUuid} targetUnverified={targetUnverified} onNeedDomain={onNeedDomain} />
      <div className="row g-3 mb-3">
        <Stat label={t('ov.runs')} value={total} note={productsNote} />
        <Stat label={t('ov.runtime')} value={fmtDur(totalDur)} note={total ? t('ov.perRun', { n: fmtDur(totalDur / total) }) : ''} />
        <SystemStat onOpen={() => onOpen('status')} />
        {!managed && onEngineSetup && <EngineStat onSetup={onEngineSetup} onLoad={() => onOpen('load')} />}
        <PluginSlot name="overview-stats" Stat={Stat} access={access} onOpen={onOpen} />
      </div>
      <div className="row g-3">
        <div className="col-lg-8">
          <div className="sqa-card h-100">
            <div className="sqa-card-header">
              <h2 className="h6 sqa-muted text-uppercase small mb-0">{t('ov.chart')}</h2>
            </div>
            <div className="sqa-card-body">
              {total ? (
                <EChart title={t('chart.runtimeAlt', { n: asc.length })} option={option} height={300} notMerge />
              ) : (
                <p className="sqa-muted mb-0">{t('ov.noRuns')}</p>
              )}
            </div>
          </div>
        </div>
        <div className="col-lg-4">
          <div className="sqa-card h-100">
            <div className="sqa-card-header">
              <h2 className="h6 sqa-muted text-uppercase small mb-0">{t('news.title')}</h2>
            </div>
            <div className="sqa-card-body">
              {news.length ? (
                <ul className="list-unstyled mb-0 small" style={{ maxHeight: 300, overflowY: 'auto' }}>
                  {news.map((n) => (
                    <li key={n.id} className="mb-2 pb-2 border-bottom">
                      <div className="sqa-muted">{fmtDateTime(n.published, lang).split(',')[0]}</div>
                      <strong>{inLanguage(n.title, lang)}</strong>
                      <div style={{ whiteSpace: 'pre-line' }}>{inLanguage(n.body, lang)}</div>
                      {n.link && (
                        <a href={n.link} target="_blank" rel="noopener noreferrer">
                          {t('news.more')}
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="sqa-muted mb-0">{t('news.empty')}</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
