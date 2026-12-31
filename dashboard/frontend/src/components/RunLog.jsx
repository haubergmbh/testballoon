import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { addSteps, elapsed, logLines } from '../runsteps.js'
import { fmtSecond } from '../time.js'

const POLL_MS = 3000
const OPEN = new Set(['queued', 'dispatched', 'running'])

// The live log of one test: the newest step on top, while the test runs with the time it has been running for.
// card: in a card of its own, or nothing at all when there is no log. A test that went well shows it only when it has steps.
export default function RunLog({ run, card = false }) {
  const { t } = useLang()
  const [log, setLog] = useState(null) // { status, started, steps, ahead: seconds the clock of the server is ahead }
  const [problem, setProblem] = useState('') // '' | 'none' | 'offline'
  const [now, setNow] = useState(() => Date.now() / 1000)

  useEffect(() => {
    let alive = true
    let timer = null
    let steps = []
    const ask = () =>
      api
        .runSteps(run, steps.length ? steps[steps.length - 1].n : 0)
        .then((r) => {
          if (!alive) return
          steps = addSteps(steps, r.steps)
          setLog({ ...r, steps, ahead: r.now - Date.now() / 1000 })
          setProblem('')
          if (OPEN.has(r.status)) timer = setTimeout(ask, POLL_MS)
        })
        .catch((e) => {
          if (!alive) return
          // Runs outside of the job queue have no log; anything else may pass.
          const gone = [401, 403, 404].includes(e.code)
          setProblem(gone ? 'none' : 'offline')
          if (!gone) timer = setTimeout(ask, POLL_MS * 3)
        })
    ask()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [run])

  const running = Boolean(log) && log.status === 'running'
  useEffect(() => {
    if (!running) return undefined
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000)
    return () => clearInterval(timer)
  }, [running])

  const since = (at) => elapsed(now + log.ahead - at)
  const rows = log ? logLines(log, t) : []
  let empty = ''
  if (problem === 'none') empty = t('step.noneAtAll')
  else if (log && OPEN.has(log.status) && !running) empty = t('step.queued')
  else if (log && log.started && !log.steps.length) empty = t(running ? 'step.none' : 'step.noneSent')
  if (card && (!log || (log.status === 'succeeded' && !log.steps.length))) return null
  const body = (
    <section className="sqa-log" aria-label={t('step.title')}>
      <div className="d-flex flex-wrap justify-content-between gap-2 small">
        <span className="fw-semibold">{t('step.title')}</span>
        {running && log.started && <span className="sqa-muted">{t('step.total', { time: since(log.started) })}</span>}
      </div>
      {problem === 'offline' && (
        <div className="small sqa-muted" role="status">
          {t('step.offline')}
        </div>
      )}
      {empty && <div className="small sqa-muted">{empty}</div>}
      {rows.length > 0 && (
        <ol className="sqa-log-steps" reversed tabIndex={0} aria-label={t('step.title')}>
          {rows.map((s, i) => (
            <li key={s.key} className={running && i === 0 ? 'current' : undefined}>
              <span className="sqa-log-time">{fmtSecond(s.at)}</span>
              <span>
                {s.problem && <i className="bi bi-exclamation-triangle me-1" aria-hidden="true"></i>}
                {[s.what, ...s.about].join(' · ')}
                {running && i === 0 && <span className="sqa-muted"> · {t('step.since', { time: since(s.at) })}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
  return card ? (
    <div className="sqa-card my-3">
      <div className="sqa-card-body">{body}</div>
    </div>
  ) : (
    body
  )
}
