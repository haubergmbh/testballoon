import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { MAX_COMPARE } from '../viewspec/capabilities.js'
import RunsTable from './RunsTable.jsx'

// Choose the runs of a new comparison: two to five, or one run with the one before it.
export default function ComparePick({ section, selected, onSelected, onCompare, onBack, readOnly }) {
  const { t } = useLang()
  const [runs, setRuns] = useState(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    setRuns(null)
    setFailed(false)
    api
      .runs({ suite: section, limit: 200 })
      .then((rows) => {
        if (alive) setRuns(Array.isArray(rows) ? rows : [])
      })
      .catch(() => {
        if (alive) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [section])

  const toggle = (run) => {
    const id = run.run_uuid
    onSelected(selected.includes(id) ? selected.filter((x) => x !== id) : selected.length >= MAX_COMPARE ? selected : [...selected, id])
  }

  return (
    <>
      <button type="button" className="btn btn-sm btn-link px-0 mb-2" onClick={onBack}>
        <i className="bi bi-arrow-left" aria-hidden="true"></i> {t('cmp.backList')}
      </button>
      {failed && (
        <div className="alert alert-warning" role="alert">
          {t('cmp.runsFailed')}
        </div>
      )}
      {!runs && !failed && <p className="sqa-muted">{t('runs.loading')}</p>}
      {runs && (
        <RunsTable title={t('cmp.new1')} hint={t('cmp.pickHint')} runs={runs} pick={{ selected, onToggle: toggle, onPair: onCompare }} readOnly={readOnly} />
      )}
      {selected.length > 0 && (
        <div className="sqa-compare-bar" role="region" aria-label={t('runs.compare')}>
          <span aria-live="polite">{selected.length === 1 ? t('cmp.pickOne') : t('cmp.picked', { n: selected.length })}</span>
          <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => onSelected([])}>
            {t('runs.clear')}
          </button>
          <button type="button" className="btn btn-sm btn-primary" disabled={selected.length < 2} onClick={() => onCompare(selected)}>
            {t('cmp.go')}
          </button>
        </div>
      )}
    </>
  )
}
