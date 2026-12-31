import { useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { AI_STEPS, nextStep } from '../aieval.js'
import { useLang } from '../i18n.js'

const ASK_MS = 1000
const SHOW_MS = 500
const LONG_S = 20

// Whether this request still runs, e.g. because its window was closed or the page loaded again meanwhile.
export const aiRunning = (job) =>
  api.aiProgress(job).then(
    (p) => Boolean(p.step),
    () => false,
  )

// What the server does while an AI answer is on its way. Mount it for the time of the request. onEnd: this view
// did not send the request itself, so it is told when the request is over, with the reason of a failure.
export default function AiProgress({ job, onEnd }) {
  const { t } = useLang()
  const [shown, setShown] = useState(0)
  const [since, setSince] = useState(0) // waiting for the provider
  const [seconds, setSeconds] = useState(0)
  const server = useRef('')
  const end = useRef(onEnd)
  end.current = onEnd

  useEffect(() => {
    let timer
    let alive = true
    const ask = async () => {
      try {
        const p = await api.aiProgress(job)
        if (!alive) return
        if (p.step) {
          server.current = p.step
          if (end.current) setShown(AI_STEPS.indexOf(p.step)) // the steps before are long over
          if (p.step === 'wait') setSince((old) => old || Date.now() - p.seconds * 1000)
        } else if (end.current) {
          end.current(p.failed)
          return
        }
      } catch {
        /* the request itself reports what went wrong */
      }
      if (alive) timer = setTimeout(ask, ASK_MS)
    }
    ask()
    const show = setInterval(() => setShown((s) => nextStep(s, server.current)), SHOW_MS)
    return () => {
      alive = false
      clearTimeout(timer)
      clearInterval(show)
    }
  }, [job])

  const waiting = AI_STEPS[shown] === 'wait'
  useEffect(() => {
    if (!since) return undefined
    const timer = setInterval(() => setSeconds(Math.round((Date.now() - since) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [since])

  return (
    <div className="sqa-ai-steps small d-print-none">
      <span className="visually-hidden" role="status">
        {t('ai.step.' + AI_STEPS[shown])}
      </span>
      <ol className="list-unstyled mb-0">
        {AI_STEPS.slice(0, shown + 1).map((step, i) => (
          <li key={step} className={i < shown ? 'sqa-muted' : 'fw-semibold'}>
            {i < shown ? <i className="bi bi-check2" aria-hidden="true"></i> : <span className="spinner-border spinner-border-sm" aria-hidden="true" />}
            <span>
              {t('ai.step.' + step)}
              {i === shown && waiting && seconds > 0 && <span className="sqa-muted fw-normal"> · {t('ai.step.seconds', { n: seconds })}</span>}
            </span>
          </li>
        ))}
      </ol>
      {waiting && seconds >= LONG_S && <p className="sqa-muted mt-1 mb-0">{t('ai.step.long')}</p>}
    </div>
  )
}
