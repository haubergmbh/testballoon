import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { requestErrText } from '../runerror.js'
import { FieldLabel } from './Help.jsx'

// Hide findings for good: on their pages or on the whole site. A severe finding starts with its pages
// only, so the same gap on another page is still reported.
export default function IgnoreDialog({ rows, title, onClose, onDone }) {
  const { t } = useLang()
  const hasPages = rows.some((f) => f.url)
  const [wholeSite, setWholeSite] = useState(!(hasPages && rows.some((f) => ['critical', 'high'].includes(f.severity))))
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  function submit(e) {
    e.preventDefault()
    setBusy(true)
    api
      .ignore(
        rows.map((f) => f.id),
        wholeSite,
        reason,
      )
      .then(onDone)
      .catch((err) => {
        setError(requestErrText(t, err.message))
        setBusy(false)
      })
  }
  const option = (value, label, hint) => (
    <div className="form-check mb-1">
      <input
        className="form-check-input"
        type="radio"
        name="ign-where"
        id={'ign-' + value}
        checked={wholeSite === value}
        onChange={() => setWholeSite(value)}
      />
      <label className="form-check-label" htmlFor={'ign-' + value}>
        {label}
        {hint && <span className="d-block small sqa-muted">{hint}</span>}
      </label>
    </div>
  )

  return (
    <div className="sqa-modal-backdrop" onClick={onClose} role="presentation">
      <div className="sqa-card sqa-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('ign.hide')}>
        <form onSubmit={submit}>
          <div className="sqa-card-header">
            <h2 className="h6 mb-0">{t('ign.hide')}</h2>
          </div>
          <div className="sqa-card-body">
            <p className="fw-semibold mb-2 text-break">{title || (rows.length === 1 ? rows[0].name : t('ign.selected', { n: rows.length }))}</p>
            <p className="small">{t('ign.intro')}</p>
            {hasPages && (
              <fieldset className="mb-3">
                <legend className="fs-6 fw-semibold">{t('ign.where')}</legend>
                {option(true, t('ign.site'))}
                {option(false, t('ign.pages'), t('ign.pagesHint'))}
              </fieldset>
            )}
            <FieldLabel htmlFor="ign-reason" className="small" help={t('help.ignore.reason')}>
              {t('ign.reason')}
            </FieldLabel>
            <input id="ign-reason" className="form-control form-control-sm" maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} />
            <p className="small sqa-muted mt-2 mb-0">{t('ign.worse')}</p>
            {error && (
              <div className="alert alert-warning mt-3 mb-0" role="alert">
                {error}
              </div>
            )}
            <div className="d-flex justify-content-end gap-2 mt-3">
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={onClose}>
                {t('trig.cancel')}
              </button>
              <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>
                {t('ign.hide')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}
