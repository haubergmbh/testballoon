import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { aiForm, aiKeyKept } from '../aieval.js'
import { useLang } from '../i18n.js'
import { aiErrText } from '../runerror.js'
import { FieldLabel } from './Help.jsx'

// The user's own AI provider: provider, address, model, key and a connection test. The key goes to the
// server once and never comes back; it stays only as long as provider and address stay the same.
export default function AiConnection({ readOnly = false, onReady, onChange }) {
  const { t } = useLang()
  const [providers, setProviders] = useState(null) // null = loading
  const [stored, setStored] = useState(null)
  const [form, setForm] = useState(null)
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState('') // save | test | delete
  const [note, setNote] = useState(null) // { ok, text }
  const [loadError, setLoadError] = useState(false)

  const load = () =>
    api.aiConnection().then((r) => {
      setProviders(r.providers || {})
      setStored(r.connection || {})
      setForm(aiForm(r.connection, r.providers))
    })
  useEffect(() => {
    load().catch(() => setLoadError(true))
  }, [])

  if (loadError) return <p className="text-danger mb-0">{t('ai.loadFailed')}</p>
  if (!form) return <p className="sqa-muted mb-0">{t('runs.loading')}</p>

  const change = (upd) => {
    setForm({ ...form, ...upd })
    setErrors({})
    setNote(null)
  }
  const call = (what, request, onOk) => {
    setBusy(what)
    setErrors({})
    setNote(null)
    request
      .then((r) => {
        if (r.status === 'ok') return onOk(r)
        if (r.status === 'invalid') setErrors(r.errors || {})
        else setNote({ ok: false, text: aiErrText(t, r.reason) })
        return undefined
      })
      .catch((e) => setNote({ ok: false, text: aiErrText(t, e && e.message) }))
      .finally(() => {
        setBusy('')
        if (onChange) onChange()
      })
  }
  const save = () =>
    call('save', api.aiSave(form), () =>
      load().then(() => {
        setNote({ ok: true, text: t('rs.saved') })
        if (onReady) onReady(true)
      }),
    )
  const test = () => call('test', api.aiTest(form), (r) => setNote({ ok: true, text: t('ai.testOk', { s: (r.ms / 1000).toFixed(1) }) }))
  const remove = () => {
    if (!window.confirm(t('ai.deleteConfirm'))) return
    call('delete', api.aiDelete(), () =>
      load().then(() => {
        if (onReady) onReady(false)
      }),
    )
  }

  const errLine = (f) =>
    errors[f] ? (
      <div className="text-danger small mt-1">
        {t(errors[f] === 'https' ? 'ai.errHttps' : errors[f] === 'required' ? 'cred.err.required' : 'cred.err.invalid')}
      </div>
    ) : null
  const custom = form.provider === 'custom'
  const locked = readOnly || Boolean(busy)

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
    >
      <p className="sqa-muted small">{t('ai.intro')}</p>
      <div className="row g-3">
        <div className="col-sm-6">
          <FieldLabel htmlFor="ai-provider" help={t('help.ai.provider')}>
            {t('ai.provider')}
          </FieldLabel>
          <select
            id="ai-provider"
            className="form-select"
            value={form.provider}
            disabled={locked}
            onChange={(e) => change({ provider: e.target.value, address: providers[e.target.value] || '', model: '', key: '' })}
          >
            {Object.keys(providers).map((p) => (
              <option key={p} value={p}>
                {t('ai.provider.' + p)}
              </option>
            ))}
          </select>
          {errLine('provider')}
        </div>
        <div className="col-sm-6">
          <FieldLabel htmlFor="ai-model" help={t('help.ai.model')}>
            {t('ai.model')}
          </FieldLabel>
          <input
            id="ai-model"
            type="text"
            className="form-control"
            value={form.model}
            disabled={locked}
            maxLength={128}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => change({ model: e.target.value })}
          />
          {errLine('model')}
        </div>
        <div className="col-12">
          <FieldLabel htmlFor="ai-address" help={t('help.ai.address')}>
            {t('ai.address')}
          </FieldLabel>
          <input
            id="ai-address"
            type="text"
            inputMode="url"
            className="form-control"
            value={form.address}
            disabled={locked}
            maxLength={500}
            autoComplete="off"
            spellCheck={false}
            placeholder={custom ? 'https://llm.example.com/v1' : ''}
            onChange={(e) => change({ address: e.target.value })}
          />
          {errLine('address')}
        </div>
        <div className="col-12">
          <FieldLabel htmlFor="ai-key" help={t('help.ai.key')}>
            {t('ai.key')}
            {custom && ` (${t('ai.optional')})`}
          </FieldLabel>
          <input
            id="ai-key"
            type="password"
            className="form-control"
            value={form.key}
            disabled={locked}
            maxLength={1024}
            autoComplete="new-password"
            placeholder={aiKeyKept(form, stored) ? t('cred.pwKeep') : ''}
            onChange={(e) => change({ key: e.target.value })}
          />
          {stored.has_key && !aiKeyKept(form, stored) && <div className="form-text">{t('ai.keyAgain')}</div>}
          {errLine('key')}
        </div>
      </div>
      <p className="sqa-muted small mt-3">{t('ai.privacy')}</p>
      {!readOnly && (
        <div className="d-flex flex-wrap align-items-center gap-2">
          <button type="submit" className="btn btn-primary btn-sm" disabled={locked}>
            {busy === 'save' ? t('rs.saving') : t('rs.save')}
          </button>
          <button type="button" className="btn btn-outline-primary btn-sm" disabled={locked} onClick={test}>
            {busy === 'test' ? t('ai.testing') : t('ai.test')}
          </button>
          {stored.provider && (
            <button type="button" className="btn btn-outline-danger btn-sm" disabled={locked} onClick={remove}>
              {t('ai.delete')}
            </button>
          )}
        </div>
      )}
      <div className="small mt-2" role="status">
        {note && <span className={note.ok ? 'text-success' : 'text-danger'}>{note.text}</span>}
      </div>
    </form>
  )
}
