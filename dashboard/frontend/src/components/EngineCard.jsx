import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { engineResult } from '../enginetexts.js'
import { useLang } from '../i18n.js'
import { accessLink } from '../links.js'
import { zoneName } from '../zones.js'
import { FieldLabel } from './Help.jsx'
import { ConnectionLight } from './ResultBlocks.jsx'
import SettingsCard from './SettingsCard.jsx'

// Address and token of TestBalloon Turbine, our cloud engine. The stored token is never shown.
export default function EngineCard({ readOnly = false, open = false }) {
  const { t, lang } = useLang()
  const [data, setData] = useState(null)
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [edit, setEdit] = useState(false) // the form, once connected only on demand
  const show = (r) => {
    setData(r)
    setUrl(r.url || '')
    setToken('')
    setEdit(false)
    setResult(r.result || '')
  }

  useEffect(() => {
    api
      .engine()
      .then(show)
      .catch(() => setResult('failed'))
  }, [])
  const send = (what, body) => {
    setBusy(true)
    setResult('')
    api
      .engineChange(what, body)
      .then((r) => show({ available: true, ...r }))
      .catch((e) => setResult((e && e.message) || 'failed'))
      .finally(() => setBusy(false))
  }
  if (data && !data.available) return null
  const connected = Boolean(data && data.connected)
  const works = connected && data.result === 'ok'
  const zones = data && data.zones
  const form = !connected || edit

  return (
    <SettingsCard
      title={
        <>
          <i className="bi bi-fan me-1" aria-hidden="true"></i> {t('engine.title')}
        </>
      }
      words="engine"
      hint={t('set.hint.engine')}
      defaultOpen={open}
      status={data && (connected || data.unreadable ? <ConnectionLight works={works} failed /> : 'none')}
    >
      <p className="small">{t('engine.intro')}</p>
      {data && !connected && !readOnly && (
        <>
          <p className="small mb-2">{t('engine.getToken')}</p>
          <p>
            <a className="btn btn-sm btn-outline-primary" href={accessLink(lang)} target="_blank" rel="noopener noreferrer">
              {t('engine.request')} <i className="bi bi-box-arrow-up-right" aria-hidden="true"></i>
            </a>
          </p>
        </>
      )}
      {connected && !edit && (
        <p className="small text-break mb-1">
          {t('engine.url')}: {data.url}
        </p>
      )}
      {zones && <p className="small">{zones.length ? t('engine.zones', { zones: zones.map((z) => zoneName(t, z)).join(', ') }) : t('engine.noZones')}</p>}
      {data && data.minutes != null && (
        <p className="small">
          {t('engine.minutes', { n: data.minutes })}
          {data.topup && (
            <>
              {' '}
              ·{' '}
              <a href={data.topup} target="_blank" rel="noopener noreferrer">
                {t('engine.topup')}
              </a>
            </>
          )}
        </p>
      )}
      {data && data.unreadable && <p className="text-danger small">{t('engine.unreadable')}</p>}
      {data && !readOnly && form && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            send('save', { url, token })
          }}
        >
          <p className="sqa-muted small">{t('engine.sent')}</p>
          <div className="row g-3">
            <div className="col-sm-6">
              <FieldLabel htmlFor="engine-url" help={t('help.engine.url')}>
                {t('engine.url')}
              </FieldLabel>
              <input id="engine-url" type="url" className="form-control" value={url} disabled={busy} onChange={(e) => setUrl(e.target.value)} required />
            </div>
            <div className="col-sm-6">
              <FieldLabel htmlFor="engine-token" help={t('help.engine.token')}>
                {t('engine.token')}
              </FieldLabel>
              <input
                id="engine-token"
                type="password"
                autoComplete="off"
                className="form-control"
                value={token}
                disabled={busy}
                aria-describedby={connected ? 'engine-keep' : undefined}
                onChange={(e) => setToken(e.target.value)}
              />
              {connected && (
                <div id="engine-keep" className="form-text">
                  {t('engine.keep')}
                </div>
              )}
            </div>
          </div>
          <div className="d-flex flex-wrap gap-2 mt-3">
            <button type="submit" className="btn btn-sm btn-primary" disabled={busy || (!connected && !token.trim())}>
              {t(busy ? 'engine.working' : 'engine.save')}
            </button>
            {connected && (
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                disabled={busy}
                onClick={() => {
                  show(data)
                  setResult(data.result)
                }}
              >
                {t('engine.cancel')}
              </button>
            )}
          </div>
        </form>
      )}
      {!readOnly && !form && (
        <div className="d-flex flex-wrap gap-2 mt-3">
          <button type="button" className="btn btn-sm btn-outline-primary" disabled={busy} onClick={() => send('test')}>
            {t(busy ? 'engine.working' : 'engine.test')}
          </button>
          <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy} onClick={() => setEdit(true)}>
            {t('engine.edit')}
          </button>
          <button type="button" className="btn btn-sm btn-outline-danger" disabled={busy} onClick={() => send('delete')}>
            {t('engine.remove')}
          </button>
        </div>
      )}
      <div className="small mt-2" role="status">
        {result && <span className={result === 'ok' ? 'text-success' : 'text-danger'}>{engineResult(t, result)}</span>}
      </div>
    </SettingsCard>
  )
}
