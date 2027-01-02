import { useLang } from '../i18n.js'
import { canAgain } from '../again.js'
import { clock } from '../loadlive.js'
import { usedText } from '../loadtest.js'
import { endReason } from '../runqueue.js'
import { elapsed } from '../runsteps.js'
import { beyondSite, siteOf } from '../site.js'
import { taskRun, testLabel } from '../runtests.js'
import { fmtDay } from '../time.js'
import LoadLive from './LoadLive.jsx'
import RunLog from './RunLog.jsx'
import { RunStatus } from './RunsTable.jsx'

// A test that was stopped or failed before it delivered a result: what was tested, why it
// ended and what it was charged, the values a load test measured until then, and the log. log: the answer of api.runSteps plus run_uuid.
export default function EndedRun({ log, onAgain }) {
  const { t } = useLang()
  const stopped = log.status === 'cancelled'
  const run = { run_uuid: log.run_uuid, suite: log.suite || log.kind, target: log.target, choice: log.choice }
  const after = log.started ? elapsed(log.finished - log.started) : ''
  const stoppedAt = log.measured
    ? t('end.stoppedOf', { at: clock(log.measured[0]), of: clock(log.measured[1]) })
    : t(after && log.kind !== 'performance' ? 'end.stoppedAfter' : 'end.stoppedBefore', { time: after })
  return (
    <>
      <section className="sqa-card sqa-last open mb-3" aria-label={t('end.title')} data-part="ended">
        <div>
          <div className="sqa-muted mb-2">
            {t('end.title')} · {fmtDay(String(log.created), t)}
          </div>
          <div className="d-flex flex-wrap align-items-center gap-2 mb-1">
            <RunStatus status={log.status} />
            <h2 className="h5 mb-0 text-break">{siteOf(log.target)}</h2>
          </div>
          <div className="text-break">
            {stopped ? stoppedAt : endReason(t, log)} {usedText(t, log.minutes)}
          </div>
          <div className="small sqa-muted mt-1 text-break">{[testLabel(taskRun(log), t), log.name || beyondSite(log.target)].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="sqa-last-actions">
          {onAgain && canAgain(run) && (
            <button type="button" className="btn btn-outline-secondary" onClick={() => onAgain(run)}>
              <i className="bi bi-arrow-repeat" aria-hidden="true"></i> {t('again.start')}
            </button>
          )}
        </div>
      </section>
      {log.kind === 'performance' && <LoadLive run={log.run_uuid} hideEmpty readOnly />}
      <RunLog run={log.run_uuid} card />
    </>
  )
}
