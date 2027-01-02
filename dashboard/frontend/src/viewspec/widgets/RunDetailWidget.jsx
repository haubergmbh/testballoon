import { useState } from 'react'
import LoadResult from '../../components/LoadResult.jsx'
import FindingsTable from '../../components/FindingsTable.jsx'
import Gallery from '../../components/Gallery.jsx'
import { FINDING_SUITES, VISUAL_SUITES } from '../capabilities.js'
import { chargedText } from '../../loadtest.js'
import { fmtDateTime, fmtDur } from '../../time.js'
import { useLang } from '../../i18n.js'
import { sectionOf } from '../../routes.js'
import { testLabel, testOf } from '../../runtests.js'

// The open run's drill-down: traces, the findings register
// (finding-suites) and the screenshot gallery (visual-suites). Self-gating: renders only when a single run is
// open. Findings/visual are keyed off the OPEN RUN's suite — not the nav tab —
// so a run shows its own drill-downs regardless of which product tab opened it.
export default function RunDetailWidget({ ctx }) {
  const { t } = useLang()
  const { selected } = ctx
  const [noShots, setNoShots] = useState('') // the open run when it has no screenshots
  const id = selected && selected.run_uuid
  if (!selected) return null
  return (
    <div className="sqa-card sqa-run-detail mb-3">
      <div className="sqa-card-header">
        <h2 className="h6 sqa-muted text-uppercase small mb-0">
          {t('runs.rundetail')} — {testLabel(selected, t)} · {fmtDateTime(selected.created_at)} · {fmtDur(selected.duration_ms)}
          {selected.minutes != null && ' · ' + chargedText(t, selected.minutes)}
          {selected.kpis && selected.kpis.flaky > 0 && (
            <span className="badge bg-warning text-dark ms-2" title={t('runs.flakyTitle')}>
              {t('runs.flaky', { n: selected.kpis.flaky })}
            </span>
          )}
          {selected.kpis && selected.kpis.flaky === 0 && selected.kpis.retries > 0 && (
            <span className="sqa-muted ms-2" title={t('runs.retriesTitle')}>
              ↻ {selected.kpis.retries}
            </span>
          )}
        </h2>
      </div>
      <div className="sqa-card-body">
        {ctx.traces.length > 0 && (
          <div className="mb-3 small d-print-none">
            <span className="sqa-muted me-2">{t('runs.traces')}:</span>
            {ctx.traces.map((tr) => {
              const b = import.meta.env.BASE_URL || '/'
              // The trace viewer only fetches the trace directly when the ?trace= URL is ABSOLUTE (startsWith
              // 'http'); a relative path is misread as a show-trace server file (<base>/trace/file?path=…) which
              // we do not serve → "Could not load trace". So pass the fully-qualified same-origin URL.
              const traceUrl = window.location.origin + b + 'api/trace/' + tr.id
              const href = `${b}traceviewer/index.html?trace=${encodeURIComponent(traceUrl)}`
              return (
                <button
                  key={tr.id}
                  type="button"
                  className="btn btn-link btn-sm p-0 me-3 align-baseline"
                  onClick={() => ctx.setTraceModal({ href, label: tr.label })}
                >
                  ⧉ {tr.label}
                </button>
              )
            })}
          </div>
        )}
        {selected.kpis?.traces_too_large > 0 && <p className="small sqa-muted">{t('runs.tracesTooLarge', { n: selected.kpis.traces_too_large })}</p>}
        {selected.suite === 'load' && <LoadResult run={selected} readOnly={ctx.readOnly} />}
        {FINDING_SUITES.has(selected.suite) && (
          <FindingsTable
            readOnly={ctx.readOnly}
            findings={ctx.findings}
            suite={selected.suite}
            onHide={ctx.onHideFindings}
            onIgnore={ctx.onIgnoreFindings}
            onRestore={ctx.onRestoreFindings}
          />
        )}
        {/* Only the browser tests explain missing screenshots, the other checks usually have none. */}
        {VISUAL_SUITES.has(selected.suite) && selected.run_uuid && (noShots !== id || sectionOf(selected.suite) === 'smoke') && (
          <div className={'mt-3' + (noShots === id ? ' d-print-none' : '')}>
            <div className="sqa-card">
              <div className="sqa-card-header">
                <h2 className="h6 sqa-muted text-uppercase small mb-0">{t('runs.screens')}</h2>
              </div>
              <div className="sqa-card-body">
                <Gallery
                  runUuid={selected.run_uuid}
                  off={selected.capture === 'false'}
                  crawl={testOf(selected) === 'crawl'}
                  pictures={selected.kpis?.pictures}
                  onEmpty={setNoShots}
                  includeHidden={ctx.includeHidden}
                  runs={ctx.runs}
                  readOnly={!ctx.canAct}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
