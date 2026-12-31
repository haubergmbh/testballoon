import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { PLAN_MAX_BYTES, planErrorKey, sortPlanFiles } from '../loadplan.js'
import { requestErrText } from '../runerror.js'
import { FieldLabel } from './Help.jsx'

// Upload of a user's own JMeter plan with its data files. The server checks it and names what
// cannot run; nothing of the plan is ever executed here.
export default function PlanUpload({ onClose, onSaved }) {
  const { t } = useLang()
  const [files, setFiles] = useState([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null) // { text, names }
  const [saved, setSaved] = useState(null) // answer of the server
  const { plan, data } = sortPlanFiles(files)

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const refuse = (reason, names) => setError({ text: t(planErrorKey(reason)), names: names || [] })
  const submit = async (e) => {
    e.preventDefault()
    if (files.reduce((n, f) => n + f.size, 0) > PLAN_MAX_BYTES) {
      refuse('too_large')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const texts = await Promise.all(data.map(async (f) => ({ name: f.name, text: await f.text() })))
      const r = await api.loadPlan(name.trim() || plan.name.replace(/\.jmx$/i, ''), await plan.text(), texts)
      if (r.status !== 'ok') {
        refuse(r.reason, r.names)
        return
      }
      setSaved(r)
      onSaved()
    } catch (e2) {
      setError({ text: requestErrText(t, e2.message), names: [] })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="sqa-modal-backdrop" onClick={onClose} role="presentation">
      <div className="sqa-card sqa-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('plan.title')}>
        <form onSubmit={submit}>
          <div className="sqa-card-header">
            <h2 className="h6 mb-0">{t('plan.title')}</h2>
          </div>
          <div className="sqa-card-body">
            {saved ? (
              <>
                <p role="status">{t('plan.saved', { target: saved.target })}</p>
                {saved.notes.length > 0 && (
                  <>
                    <p className="small mb-1">{t('plan.leftOut')}</p>
                    <ul className="small sqa-plan-names">
                      {saved.notes.map((n, i) => (
                        <li key={i}>{n.name}</li>
                      ))}
                    </ul>
                  </>
                )}
                <p className="small sqa-muted mb-0">{t('plan.values')}</p>
              </>
            ) : (
              <>
                <p className="small">{t('plan.intro')}</p>
                <FieldLabel htmlFor="plan-files" className="small" help={t('help.tests.planFiles')}>
                  {t('plan.files')}
                </FieldLabel>
                <input
                  id="plan-files"
                  type="file"
                  multiple
                  accept=".jmx,.csv,.txt,.tsv"
                  className="form-control mb-1"
                  onChange={(e) => {
                    setFiles([...e.target.files])
                    setError(null)
                  }}
                />
                <p className="small sqa-muted">{t('plan.filesHelp')}</p>
                <FieldLabel htmlFor="plan-name" className="small" help={t('help.tests.name')}>
                  {t('lib.name')}
                </FieldLabel>
                <input
                  id="plan-name"
                  className="form-control mb-3"
                  maxLength={255}
                  value={name}
                  placeholder={plan ? plan.name.replace(/\.jmx$/i, '') : ''}
                  onChange={(e) => setName(e.target.value)}
                />
                {error && (
                  <div className="alert alert-warning py-2 px-3 small" role="alert">
                    {error.text}
                    {error.names.length > 0 && (
                      <ul className="mb-0 mt-1 sqa-plan-names">
                        {error.names.map((n) => (
                          <li key={n}>{n}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
                <details className="small mb-2">
                  <summary>{t('plan.whatRuns')}</summary>
                  <p className="mb-1 mt-1">{t('plan.runs')}</p>
                  <p className="mb-0">{t('plan.runsNot')}</p>
                </details>
                <p className="small sqa-muted mb-0">{t('plan.trademark')}</p>
              </>
            )}
          </div>
          <div className="d-flex justify-content-end gap-2 p-3 pt-0">
            {saved ? (
              <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
                {t('lib.close')}
              </button>
            ) : (
              <>
                <button type="button" className="btn btn-outline-secondary btn-sm" onClick={onClose}>
                  {t('lib.cancel')}
                </button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !plan}>
                  {t(busy ? 'plan.checking' : 'plan.upload')}
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  )
}
