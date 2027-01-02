import { useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { inLanguage } from '../texts.js'
import { isSelf, pathOf } from '../monitorstate.js'
import { useProof } from '../proof.js'
import PagePick from './PagePick.jsx'
import { SiteOption } from './Proof.jsx'
import { registry } from '../plugins.js'
import { requestErrText } from '../runerror.js'
import Help, { FieldLabel } from './Help.jsx'

// Add or change one check. The domain of an existing check stays: its history belongs to it. Plugins add kinds of checks.
export default function MonitorForm({ check, domains, intervals, onSaved, onCancel }) {
  const { t, lang } = useLang()
  const { missing } = useProof()
  const self = !!check && isSelf(check)
  const [f, setF] = useState({
    domain: check?.domain || domains.find((d) => !missing(d)) || '',
    path: check?.path || '/',
    name: check?.name || '',
    contains: check?.contains || '',
    interval_s: Math.max(check?.interval_s || 300, intervals[0]),
    slow_ms: String(check?.slow_ms || 2000),
    cert_check: check?.cert_check !== false,
    kind: check?.kind || '',
    config: check?.config || {},
  })
  const [extra, setExtra] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (key) => (e) => setF({ ...f, [key]: e.target.value })
  const kind = registry.monitorKinds[f.kind]
  const own = {
    config: f.config,
    setConfig: (config) => setF((old) => ({ ...old, config })),
    domain: f.domain, // an account belongs to one website
    path: f.path,
    setPath: (path) => setF((old) => ({ ...old, path })),
    extra,
    setExtra,
  }
  const pickKind = (name) => setF({ ...f, kind: name, config: {}, interval_s: Math.max(f.interval_s, registry.monitorKinds[name]?.minInterval || 0) })
  const options = intervals.filter((s) => !kind || s >= kind.minInterval)
  const submit = async (e) => {
    e.preventDefault()
    const path = self ? '/' : pathOf(f.path, f.domain)
    if (!path) {
      setError('monitor_bad_path')
      return
    }
    setBusy(true)
    setError('')
    try {
      const r = await api.monitorSave({
        uuid: check?.uuid || '',
        domain: f.domain,
        path,
        name: f.name,
        contains: f.contains,
        interval_s: Number(f.interval_s),
        slow_ms: Number(f.slow_ms),
        cert_check: f.cert_check,
        kind: f.kind,
        config: f.config,
      })
      onSaved(r.uuid)
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }
  return (
    <>
      <form className="sqa-card mb-3" onSubmit={submit} aria-label={t(check ? 'mon.edit' : 'mon.add')}>
        <div className="sqa-card-header">
          <h3 className="h6 mb-0">{t(check ? 'mon.edit' : 'mon.add')}</h3>
        </div>
        <div className="sqa-card-body">
          {error && (
            <div className="alert alert-warning py-2" role="alert">
              {inLanguage(kind?.errors[error], lang) || requestErrText(t, error)}
            </div>
          )}
          <div className="row g-3">
            {!self && (
              <>
                <div className="col-12 col-md-6">
                  <FieldLabel htmlFor="mon-domain" help={t('help.monitor.domain')}>
                    {t('mon.f.domain')}
                  </FieldLabel>
                  <select
                    id="mon-domain"
                    className="form-select"
                    value={f.domain}
                    onChange={(e) => setF({ ...f, domain: e.target.value, config: {} })}
                    disabled={!!check}
                  >
                    {(check ? [check.domain] : domains).map((d) => (
                      <SiteOption key={d} site={d} locked />
                    ))}
                  </select>
                </div>
                <div className="col-12 col-md-6">
                  <FieldLabel htmlFor="mon-path" help={t('help.monitor.path')}>
                    {t('mon.f.path')}
                  </FieldLabel>
                  <input id="mon-path" className="form-control" value={f.path} onChange={set('path')} maxLength={600} />
                  {!kind && (
                    <div className="mt-2">
                      <PagePick key={f.domain} id="mon-pick" domain={f.domain} path={f.path} onPick={(path) => setF({ ...f, path })} />
                    </div>
                  )}
                </div>
                <div className="col-12 col-md-6">
                  <FieldLabel htmlFor="mon-name" help={t('help.monitor.name')}>
                    {t('mon.f.name')}
                  </FieldLabel>
                  <input id="mon-name" className="form-control" value={f.name} onChange={set('name')} maxLength={80} />
                </div>
                <div className="col-12 col-md-6">
                  <FieldLabel htmlFor="mon-contains" help={t('help.monitor.contains')}>
                    {inLanguage(kind?.contains, lang) || t('mon.f.contains')}
                  </FieldLabel>
                  <input id="mon-contains" className="form-control" value={f.contains} onChange={set('contains')} maxLength={200} />
                </div>
                <div className="col-12 col-md-6">
                  <div className="form-check">
                    <input
                      id="mon-cert"
                      className="form-check-input"
                      type="checkbox"
                      checked={f.cert_check}
                      onChange={(e) => setF({ ...f, cert_check: e.target.checked })}
                    />
                    <label className="form-check-label" htmlFor="mon-cert">
                      {t('mon.f.cert')}
                    </label>
                    <Help label={t('mon.f.cert')} text={t('help.monitor.cert')} />
                  </div>
                </div>
                {Object.entries(registry.monitorKinds).map(([name, k]) => (
                  <div className="col-12 col-md-6" key={name}>
                    <div className="form-check">
                      <input
                        id={'mon-kind-' + name}
                        className="form-check-input"
                        type="checkbox"
                        checked={f.kind === name}
                        onChange={(e) => pickKind(e.target.checked ? name : '')}
                      />
                      <label className="form-check-label" htmlFor={'mon-kind-' + name}>
                        {inLanguage(k.label, lang)}
                      </label>
                      {k.hint && <Help label={inLanguage(k.label, lang)} text={inLanguage(k.hint, lang)} />}
                    </div>
                  </div>
                ))}
                {kind && (
                  <div className="col-12">
                    <kind.Fields {...own} />
                  </div>
                )}
              </>
            )}
            <div className="col-6">
              <FieldLabel htmlFor="mon-interval" help={t('help.monitor.interval')}>
                {t('mon.f.interval')}
              </FieldLabel>
              <select id="mon-interval" className="form-select" value={f.interval_s} onChange={set('interval_s')}>
                {options.map((s) => (
                  <option key={s} value={s}>
                    {t('mon.f.minutes', { n: s / 60 })}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-6">
              <FieldLabel htmlFor="mon-slow" help={inLanguage(kind?.slow, lang) || t('help.monitor.slow')}>
                {t('mon.f.slow')}
              </FieldLabel>
              <input
                id="mon-slow"
                className="form-control"
                type="number"
                min="100"
                max="10000"
                step="100"
                required
                value={f.slow_ms}
                onChange={set('slow_ms')}
              />
            </div>
          </div>
          <div className="d-flex gap-2 mt-3">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {t(busy ? 'mon.f.saving' : 'mon.f.save')}
            </button>
            <button type="button" className="btn btn-outline-secondary" disabled={busy} onClick={onCancel}>
              {t('trig.cancel')}
            </button>
          </div>
        </div>
      </form>
      {!self && kind?.Below && <kind.Below {...own} />}
    </>
  )
}
