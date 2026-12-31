import { useCallback, useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { inLanguage } from '../texts.js'
import { Light } from './ResultBlocks.jsx'
import { runErrText, runCodeText } from '../runerror.js'
import { fmtDateTime } from '../time.js'
import { RunTime, StopRun } from './RunsTable.jsx'
import { StatusMark, TableCard } from './tablekit.jsx'

// Runner page: status card and job list. Runs start in the sections and the overview.
// Managed, the list holds the jobs of the engine only.
const OPEN = new Set(['queued', 'running'])

function StatusCard({ status, limit }) {
  const { t } = useLang()
  const state = ['ok', 'warn'].includes(status.state) ? status.state : 'down'
  const engine = status.type === 'engine'
  const stats = [
    ['run.statRunning', `${status.running} / ${limit}`],
    ['run.statQueued', status.queued],
    ['run.statDone', status.done_24h],
    ['run.statFailed', status.failed_24h],
  ]
  return (
    <section className="sqa-card" aria-label={t('run.runner')}>
      <div className="sqa-card-header flex-wrap gap-2">
        <h2 className="h6 mb-0">
          <i className={`bi ${engine ? 'bi-cloud' : 'bi-pc-display'} me-2`} aria-hidden="true"></i>
          {t(engine ? 'run.typeEngine' : 'run.typeLocal')}
        </h2>
        <Light state={state} label={t('run.light.' + state)} />
      </div>
      <div className="sqa-card-body">
        <p className="small sqa-muted mb-3">
          {status.seen ? t('run.seen', { time: fmtDateTime(new Date(status.seen * 1000).toISOString()) }) : t('run.neverSeen')}
          {status.state !== 'ok' && ` ${t(engine ? 'run.fixEngine' : 'run.fixLocal')}`}
        </p>
        <dl className="row g-3 mb-0">
          {stats.map(([key, value]) => (
            <div key={key} className="col-6 col-md-3">
              <dt className="small sqa-muted fw-normal">{t(key)}</dt>
              <dd className="fs-5 mb-0">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}

export default function RunnerPanel({ readOnly = false, intro = '' }) {
  const { t, lang } = useLang()
  const [jobs, setJobs] = useState([])
  const [limit, setLimit] = useState(1)
  const [status, setStatus] = useState(null)
  const [msg, setMsg] = useState(null)
  const [busy, setBusy] = useState(false)

  const loadJobs = useCallback(
    () =>
      api
        .runnerJobs()
        .then((r) => {
          setJobs(r.jobs || [])
          setLimit(r.concurrency || 1)
          setStatus(r.runner || null)
        })
        .catch(() => {}),
    [],
  )
  useEffect(() => {
    loadJobs()
  }, [loadJobs])

  // Poll every 4 s while a job is open, else every 20 s for the status card.
  const anyOpen = jobs.some((j) => OPEN.has(j.status))
  useEffect(() => {
    const id = setInterval(loadJobs, anyOpen ? 4000 : 20000)
    return () => clearInterval(id)
  }, [anyOpen, loadJobs])

  const act = async (fn) => {
    setBusy(true)
    setMsg(null)
    try {
      await fn()
    } catch (e) {
      setMsg({ cls: 'danger', text: runErrText(t, e && e.message) })
    } finally {
      setBusy(false)
    }
  }

  const cancel = (uuid) =>
    act(async () => {
      await api.runnerCancel(uuid)
      loadJobs()
    })

  return (
    <div className="d-flex flex-column gap-4">
      {msg && (
        <div className={`alert alert-${msg.cls} py-2 mb-0`} role="status">
          {msg.text}
        </div>
      )}

      {status && <StatusCard status={status} limit={limit} />}

      <p className="sqa-muted mb-0">{intro || t('run.startHint')}</p>

      <TableCard title={t('run.jobs')} hint={t('run.jobs_hint')}>
        {jobs.length === 0 ? (
          <p className="sqa-table-text">{t('run.noJobs')}</p>
        ) : (
          <table className="sqa-table sqa-stack">
            <thead>
              <tr>
                <th scope="col">{t('run.kind')}</th>
                <th scope="col">{t('run.status')}</th>
                <th scope="col">{t('run.created')}</th>
                <th scope="col">{t('runs.address')}</th>
                <td></td>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.uuid}>
                  <td>
                    <strong>{j.label ? inLanguage(j.label, lang) : t('run.kind.' + j.kind)}</strong>
                  </td>
                  <td>
                    <StatusMark status={j.status} label={t('run.st.' + j.status)} />
                    {j.error_code && j.status !== 'cancelled' && <span className="small sqa-muted d-block">{runCodeText(t, j.error_code)}</span>}
                    {j.cancel_requested && j.status === 'done' && <span className="small sqa-muted d-block">{t('q.finishedFirst')}</span>}
                  </td>
                  <td>{j.created_at ? <RunTime value={String(Math.floor(j.created_at))} /> : '—'}</td>
                  <td className="sqa-wide">{j.target_url}</td>
                  <td className="sqa-row-actions">
                    {!readOnly && OPEN.has(j.status) && <StopRun onStop={() => cancel(j.uuid)} stopping={busy || j.cancel_requested} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </TableCard>
    </div>
  )
}
