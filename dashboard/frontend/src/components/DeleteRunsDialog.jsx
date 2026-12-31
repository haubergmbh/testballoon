import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { requestErrText } from '../runerror.js'

// Delete runs for good. The server first says what would go: comparisons go too, files in the user's own storage stay.
export default function DeleteRunsDialog({ runs, onClose, onDone }) {
  const { t } = useLang()
  const [plan, setPlan] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let alive = true
    api
      .runDeletePlan(runs)
      .then((p) => {
        if (alive) setPlan(p)
      })
      .catch((err) => {
        if (alive) setError(requestErrText(t, err.message))
      })
    return () => {
      alive = false
    }
  }, [runs, t])

  function submit(e) {
    e.preventDefault()
    setBusy(true)
    api
      .runDelete(runs)
      .then(() => onDone(runs))
      .catch((err) => {
        setError(requestErrText(t, err.message))
        setBusy(false)
      })
  }
  const count = (key, n) => t(key + (n === 1 ? '1' : ''), { n })

  return (
    <div className="sqa-modal-backdrop" onClick={onClose} role="presentation">
      <div className="sqa-card sqa-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('del.title')}>
        <form onSubmit={submit}>
          <div className="sqa-card-header">
            <h2 className="h6 mb-0">{t('del.title')}</h2>
          </div>
          <div className="sqa-card-body">
            {!plan && !error && <p className="mb-0">{t('runs.loading')}</p>}
            {plan && (
              <>
                <p className="fw-semibold mb-2">{plan.runs ? count('del.ask', plan.runs) : t('del.none')}</p>
                {plan.runs > 0 && <p className="small">{t('del.what')}</p>}
                <ul className="small mb-0">
                  {plan.open > 0 && <li>{count('del.open', plan.open)}</li>}
                  {plan.compares > 0 && <li>{count('del.compares', plan.compares)}</li>}
                  {plan.stays > 0 && <li>{count('del.stays', plan.stays)}</li>}
                  {plan.runs > 0 && <li>{t('del.backups')}</li>}
                </ul>
              </>
            )}
            {error && (
              <div className="alert alert-warning mt-3 mb-0" role="alert">
                {error}
              </div>
            )}
            <div className="d-flex justify-content-end gap-2 mt-3">
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={onClose}>
                {t('trig.cancel')}
              </button>
              <button type="submit" className="btn btn-sm btn-danger" disabled={busy || !plan || !plan.runs}>
                {t('del.final')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}
