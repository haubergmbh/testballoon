import { useEffect, useMemo, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { privacyUrl } from '../links.js'
import { countries, registrationForm } from '../registration.js'
import { optionalText } from '../texts.js'
import SettingsCard from './SettingsCard.jsx'
import { FieldLabel } from './Help.jsx'

const POLL_MS = 60000 // while the confirmation is open; the server asks at most every two minutes
const HELP = ['email', 'organisation', 'orgtype', 'move'] // the other fields speak for themselves
const TEXT_FIELDS = [
  ['firstname', 'given-name', 100],
  ['lastname', 'family-name', 100],
  ['email', 'email', 100],
  ['organisation', 'organization', 255],
]

// Registration of the dashboard. Once registered only the switch for usage data is left; a managed
// dashboard is registered by us and shows nothing but that switch.
export default function Registration({ readOnly = false }) {
  const { t, lang } = useLang()
  const [state, setState] = useState(null)
  const [form, setForm] = useState(null)
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState(null) // { ok, text }
  const lands = useMemo(() => countries(lang), [lang])

  const load = () =>
    api.registration().then((r) => {
      setState(r)
      setForm((f) => f || registrationForm(r))
    })
  useEffect(() => {
    load().catch(() => setNote({ ok: false, text: t('reg.loadFailed') }))
  }, [])
  const pending = state?.state === 'pending'
  useEffect(() => {
    if (!pending) return undefined
    const timer = setInterval(() => load().catch(() => {}), POLL_MS)
    return () => clearInterval(timer)
  }, [pending])

  if (state && !state.available) return null
  const registered = Boolean(state && (state.managed || state.state))
  const locked = readOnly || busy

  const failed = (reason) => setNote({ ok: false, text: optionalText(t, 'reg.fail.' + reason, t('reg.fail.unreachable')) })
  const call = (request, done) => {
    setBusy(true)
    setErrors({})
    setNote(null)
    request
      .then((r) => {
        if (r.status === 'invalid') return setErrors(r.errors || {})
        if (r.status !== 'ok') return failed(r.reason)
        return load().then(done)
      })
      .catch(() => failed('unreachable'))
      .finally(() => setBusy(false))
  }
  const change = (upd) => {
    setForm({ ...form, ...upd })
    setErrors({})
    setNote(null)
  }
  const save = () => call(api.registrationSave({ ...form, lang }))
  const resend = () => call(api.registrationSave({ ...registrationForm(state), move: state.move, lang }), () => setNote({ ok: true, text: t('reg.resent') }))
  const remove = () => {
    if (window.confirm(t('reg.deleteConfirm'))) call(api.registrationDelete(), () => setForm((f) => ({ ...f, move: '', usage: false })))
  }
  const label = (name) => (
    <FieldLabel htmlFor={'reg-' + name} help={HELP.includes(name) && t('help.reg.' + name)}>
      {t('reg.' + name)}
    </FieldLabel>
  )
  const error = (name) =>
    errors[name] && <div className="text-danger small mt-1">{t(errors[name] === 'required' ? 'reg.err.required' : 'reg.err.invalid')}</div>
  const usageBox = (checked, onChange, switched) => (
    <div className={'form-check' + (switched ? ' form-switch' : '')}>
      <input
        id="reg-usage"
        type="checkbox"
        className="form-check-input"
        role={switched ? 'switch' : undefined}
        checked={checked}
        disabled={locked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <label className="form-check-label small" htmlFor="reg-usage">
        {t('reg.usage')}
      </label>
    </div>
  )
  const select = (name, options) => (
    <div className="col-sm-6">
      {label(name)}
      <select id={'reg-' + name} className="form-select" value={form[name]} disabled={locked} onChange={(e) => change({ [name]: e.target.value })}>
        <option value="">{t('reg.choose')}</option>
        {options.map((o) => (
          <option key={o.code} value={o.code}>
            {o.name}
          </option>
        ))}
      </select>
      {error(name)}
    </div>
  )

  return (
    <SettingsCard
      title={t(registered ? 'reg.usageTitle' : 'reg.title')}
      words={registered ? 'registered' : 'registration'}
      hint={t('set.hint.registration')}
      status={registered ? t('set.registered') : pending && t('set.pending')}
    >
      {pending && (
        <p>
          {t('reg.pending', { email: state.form.email })}{' '}
          {!readOnly && (
            <button type="button" className="btn btn-link btn-sm p-0 align-baseline" disabled={busy} onClick={resend}>
              {t('reg.resend')}
            </button>
          )}
        </p>
      )}
      {registered && usageBox(state.usage, (on) => call(api.registrationUsage(on)), true)}
      {registered && !state.managed && (
        <p className="sqa-muted small mt-3 mb-0">
          {t('reg.number')}: <span className="user-select-all">{state.uuid}</span>
          {!readOnly && (
            <button type="button" className="btn btn-link btn-sm p-0 ms-3 align-baseline" disabled={busy} onClick={remove}>
              {t('reg.delete')}
            </button>
          )}
        </p>
      )}
      {state && !registered && (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <div className="row g-3">
            {TEXT_FIELDS.map(([name, auto, max]) => (
              <div className="col-sm-6" key={name}>
                {label(name)}
                <input
                  id={'reg-' + name}
                  type={name === 'email' ? 'email' : 'text'}
                  className="form-control"
                  value={form[name]}
                  disabled={locked}
                  maxLength={max}
                  autoComplete={auto}
                  onChange={(e) => change({ [name]: e.target.value })}
                />
                {error(name)}
              </div>
            ))}
            {select(
              'orgtype',
              state.org_types.map((code) => ({ code, name: t('reg.org.' + code) })),
            )}
            {select('country', lands)}
            <div className="col-12">
              {label('move')}
              <input
                id="reg-move"
                type="text"
                className="form-control"
                value={form.move}
                disabled={locked}
                maxLength={36}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => change({ move: e.target.value })}
              />
              {error('move')}
            </div>
            <div className="col-12">{usageBox(form.usage, (usage) => change({ usage }), false)}</div>
          </div>
          <p className="sqa-muted small mt-3">
            {t('reg.notice')}{' '}
            <a href={privacyUrl(state.url, lang)} target="_blank" rel="noreferrer">
              {t('reg.privacy')}
            </a>
          </p>
          {!readOnly && (
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {t(busy ? 'reg.sending' : 'reg.submit')}
            </button>
          )}
        </form>
      )}
      <div className="small mt-2" role="status">
        {note && <span className={note.ok ? 'text-success' : 'text-danger'}>{note.text}</span>}
      </div>
    </SettingsCard>
  )
}
