import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { isAway, loadWhenBack } from '../whenback.js'
import { useLang } from '../i18n.js'
import { FieldLabel } from './Help.jsx'
import { dimsToRows, sourceToMode, dimensionsForMode } from '../gallery/paramdims.js'

// Settings editor for the gallery query-parameter dimensions. Three modes: Automatic
// (clear override → the app-type preset applies, dimensions:null), Custom (an explicit override), Off (empty
// list). Scoped to the active target (targetUuid) with a fallback for all domains, stored like
// the run settings. "Apply preset" seeds the custom rows from the app-type preset.

export default function ParamDimensions({ targetUuid }) {
  const { t } = useLang()
  const [loading, setLoading] = useState(true)
  const [mode, setMode] = useState('auto')
  const [rows, setRows] = useState([])
  const [preset, setPreset] = useState([])
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [reset, setReset] = useState(false) // defaults filled in, not saved yet
  const [waiting, setWaiting] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    setLoading(true)
    setWaiting(false)
    setSaved(false)
    setReset(false)
    setLoadError(false)
    return loadWhenBack(() => api.sqaConfigRead('paramdimensions', targetUuid), {
      onData: (r) => {
        const cfg = r?.config || {}
        const p = Array.isArray(cfg.preset) ? cfg.preset : []
        setPreset(p)
        setMode(sourceToMode(cfg.source))
        // Custom rows prefill from the override (the effective dims when source=override); otherwise from the
        // preset so switching to Custom has a sensible starting point.
        setRows(dimsToRows(cfg.source === 'override' ? cfg.dimensions : p))
        setLoading(false)
      },
      onWait: () => setWaiting(true),
      onFail: () => setLoadError(true),
    })
  }, [targetUuid])

  const setRow = (i, field, value) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [field]: value } : r)))
  const addRow = () => setRows((rs) => [...rs, { param: '', values: '', label: '' }])
  const removeRow = (i) => setRows((rs) => rs.filter((_, j) => j !== i))
  const applyPreset = () => {
    setRows(dimsToRows(preset))
    setSaved(false)
  }

  const save = () => {
    setSaving(true)
    setSaved(false)
    setReset(false)
    setErr('')
    // null = automatic (use preset); [] = off; [...] = custom override.
    const dimensions = dimensionsForMode(mode, rows)
    api
      .sqaConfigWrite('paramdimensions', { dimensions }, targetUuid)
      .then((r) => {
        if (r?.status === 'ok') {
          setSaved(true)
          // Reflect the stored state (source/preset) — e.g. an empty custom list becomes "off".
          return api.sqaConfigRead('paramdimensions', targetUuid).then((rr) => {
            const cfg = rr?.config || {}
            setPreset(Array.isArray(cfg.preset) ? cfg.preset : [])
            setMode(sourceToMode(cfg.source))
            if (cfg.source === 'override') setRows(dimsToRows(cfg.dimensions))
          })
        }
        setErr(t('rs.saveFailed'))
        return undefined
      })
      .catch((e) => setErr(t(isAway(e) ? 'rs.saveAway' : 'rs.saveFailed')))
      .finally(() => setSaving(false))
  }

  if (loadError)
    return (
      <p className="text-danger mb-0" role="alert">
        {t('rs.loadFailed')}
      </p>
    )
  if (loading)
    return (
      <p className="sqa-muted mb-0" role="status">
        {t(waiting ? 'rs.away' : 'runs.loading')}
      </p>
    )

  const presetText = preset.length ? preset.map((d) => `${d.param}=${(d.values || []).join('/')}`).join(', ') : ''

  return (
    <div>
      <div className="mb-3">
        <FieldLabel help={t('help.dims.mode')}>{t('pd.mode')}</FieldLabel>
        <div className="btn-group" role="group" aria-label={t('pd.mode')}>
          {['auto', 'custom', 'off'].map((m) => (
            <button
              key={m}
              type="button"
              className={'btn btn-sm ' + (mode === m ? 'btn-primary' : 'btn-outline-secondary')}
              aria-pressed={mode === m}
              onClick={() => {
                setMode(m)
                setSaved(false)
                setReset(false)
              }}
            >
              {t(m === 'auto' ? 'pd.modeAuto' : m === 'custom' ? 'pd.modeCustom' : 'pd.modeOff')}
            </button>
          ))}
        </div>
      </div>

      {mode === 'auto' && <p className="sqa-muted small">{presetText ? t('pd.autoUses', { dims: presetText }) : t('pd.autoNone')}</p>}

      {mode === 'off' && <p className="sqa-muted small">{t('pd.offNote')}</p>}

      {mode === 'custom' && (
        <div className="mb-2">
          {rows.length === 0 ? (
            <p className="sqa-muted small mb-2">{t('pd.noRows')}</p>
          ) : (
            rows.map((r, i) => (
              <div className="row g-2 align-items-end mb-2" key={i}>
                <div className="col-12 col-sm-3">
                  <FieldLabel htmlFor={'dims-param-' + i} className="small" help={i === 0 ? t('help.dims.param') : ''}>
                    {t('pd.param')}
                  </FieldLabel>
                  <input
                    id={'dims-param-' + i}
                    className="form-control form-control-sm"
                    value={r.param}
                    placeholder={t('pd.paramPh')}
                    onChange={(e) => setRow(i, 'param', e.target.value)}
                  />
                </div>
                <div className="col-12 col-sm-4">
                  <FieldLabel htmlFor={'dims-values-' + i} className="small" help={i === 0 ? t('help.dims.values') : ''}>
                    {t('pd.values')}
                  </FieldLabel>
                  <input
                    id={'dims-values-' + i}
                    className="form-control form-control-sm"
                    value={r.values}
                    placeholder={t('pd.valuesPh')}
                    onChange={(e) => setRow(i, 'values', e.target.value)}
                  />
                </div>
                <div className="col-8 col-sm-3">
                  <FieldLabel htmlFor={'dims-label-' + i} className="small" help={i === 0 ? t('help.dims.label') : ''}>
                    {t('pd.label')}
                  </FieldLabel>
                  <input
                    id={'dims-label-' + i}
                    className="form-control form-control-sm"
                    value={r.label}
                    placeholder={t('pd.labelPh')}
                    onChange={(e) => setRow(i, 'label', e.target.value)}
                  />
                </div>
                <div className="col-4 col-sm-2 text-end">
                  <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => removeRow(i)}>
                    {t('pd.remove')}
                  </button>
                </div>
              </div>
            ))
          )}
          <div className="d-flex gap-2 mt-2">
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={addRow}>
              <i className="bi bi-plus-lg me-1" aria-hidden="true"></i>
              {t('pd.add')}
            </button>
            {preset.length > 0 && (
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={applyPreset}>
                <i className="bi bi-magic me-1" aria-hidden="true"></i>
                {t('pd.applyPreset')}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="d-flex flex-wrap align-items-center gap-2 mt-3">
        <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={save}>
          {saving ? t('rs.saving') : t('rs.save')}
        </button>
        <button
          type="button"
          className="btn btn-outline-secondary btn-sm"
          disabled={saving}
          onClick={() => {
            setMode('auto')
            setRows(dimsToRows(preset))
            setSaved(false)
            setErr('')
            setReset(true)
          }}
        >
          {t('rs.reset')}
        </button>
        {saved && <span className="text-success small">{t('rs.saved')} ✓</span>}
        {err && <span className="text-danger small">{err}</span>}
      </div>
      <div className="small sqa-muted mt-2" role="status">
        {reset && t('rs.resetDone')}
      </div>
    </div>
  )
}
