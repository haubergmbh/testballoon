import { useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { MAIL_PORTS, mailForm, mailPasswordKept, mailSecurity } from '../mailserver.js'
import { noticeErr } from '../noticetexts.js'
import { FieldLabel } from './Help.jsx'
import { ConnectionLight } from './ResultBlocks.jsx'

// The mail server of the dashboard. The password goes to the server once and never comes back; it
// stays only as long as server, port, encryption and user stay the same.
export default function MailServer({ server, accountEmail = '', readOnly = false, onChange }) {
  const { t, lang } = useLang()
  const [open, setOpen] = useState(!server.host)
  const [form, setForm] = useState(mailForm(server))
  const [to, setTo] = useState(null) // null = the address of the account, which may arrive later
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState('') // save | test | delete
  const [note, setNote] = useState(null) // { ok, text }

  const change = (upd) => {
    setForm({ ...form, ...upd })
    setErrors({})
    setNote(null)
  }
  const call = async (what, path, body, okText) => {
    setBusy(what)
    setErrors({})
    setNote(null)
    try {
      const r = await api.noticeChange(path, body)
      if (r.status === 'invalid') setErrors(r.errors || {})
      else if (r.status === 'failed') setNote({ ok: false, text: noticeErr(t, r.reason) })
      else {
        if (what !== 'test') setForm(mailForm((await onChange()) || {}))
        setNote({ ok: true, text: okText })
      }
    } catch (e) {
      setNote({ ok: false, text: noticeErr(t, e && e.message) })
    }
    if (what === 'test') await onChange() // the light follows the test
    setBusy('')
  }
  const remove = () => {
    if (window.confirm(t('mail.deleteConfirm'))) call('delete', 'server/delete', {}, t('mail.deleted'))
  }

  const recipient = to ?? accountEmail
  const locked = readOnly || Boolean(busy)
  const field = (name, label, props = {}, note = '') => (
    <>
      <FieldLabel htmlFor={'mail-' + name} help={t('help.mail.' + name)}>
        {label}
      </FieldLabel>
      <input
        id={'mail-' + name}
        type="text"
        className={'form-control' + (errors[name] ? ' is-invalid' : '')}
        value={form[name]}
        disabled={locked}
        autoComplete="off"
        spellCheck={false}
        aria-describedby={errors[name] ? `mail-${name}-err` : undefined}
        onChange={(e) => change({ [name]: e.target.value })}
        {...props}
      />
      {note && <div className="form-text">{note}</div>}
      {errLine(name)}
    </>
  )
  const errLine = (name) =>
    errors[name] && (
      <div id={`mail-${name}-err`} className="text-danger small mt-1">
        {t('mail.field.' + errors[name])}
      </div>
    )

  return (
    <details className="mb-3" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {t('mail.title')}
        {server.host && (
          <>
            <span className="sqa-muted text-break">: {server.host}</span> <ConnectionLight works={server.works} failed={server.failed} />
          </>
        )}
      </summary>
      <form
        className="mt-3"
        onSubmit={(e) => {
          e.preventDefault()
          call('save', 'server', form, t('rs.saved'))
        }}
      >
        <p className="sqa-muted small">{t(server.source === 'env' ? 'mail.fromEnv' : 'mail.intro')}</p>
        <div className="row g-3">
          <div className="col-sm-8">{field('host', t('mail.host'), { maxLength: 253, placeholder: 'smtp.example.com' })}</div>
          <div className="col-sm-4">{field('port', t('mail.port'), { inputMode: 'numeric', maxLength: 5 })}</div>
          <div className="col-12">
            <FieldLabel htmlFor="mail-security" help={t('help.mail.security')}>
              {t('mail.security')}
            </FieldLabel>
            <select
              id="mail-security"
              className="form-select"
              value={form.security}
              disabled={locked}
              onChange={(e) => change(mailSecurity(form, e.target.value))}
            >
              {Object.keys(MAIL_PORTS).map((s) => (
                <option key={s} value={s}>
                  {t('mail.security.' + s)}
                </option>
              ))}
            </select>
            {errLine('security')}
          </div>
          <div className="col-sm-6">{field('user', t('mail.user'), { maxLength: 254 })}</div>
          <div className="col-sm-6">
            {field(
              'password',
              t('mail.password'),
              { type: 'password', maxLength: 1024, autoComplete: 'new-password', placeholder: mailPasswordKept(form, server) ? t('cred.pwKeep') : '' },
              server.has_password && !mailPasswordKept(form, server) ? t('mail.passwordAgain') : '',
            )}
          </div>
          <div className="col-12">{field('from', t('mail.from'), { maxLength: 320, placeholder: 'testballoon@example.com' })}</div>
        </div>
        {!readOnly && (
          <>
            <div className="d-flex flex-wrap gap-2 mt-3">
              <button type="submit" className="btn btn-primary btn-sm" disabled={locked}>
                {busy === 'save' ? t('rs.saving') : t('rs.save')}
              </button>
              {server.source === 'ui' && (
                <button type="button" className="btn btn-outline-danger btn-sm" disabled={locked} onClick={remove}>
                  {t('mail.delete')}
                </button>
              )}
            </div>
            <div className="d-flex flex-wrap gap-2 align-items-end mt-3">
              <div className="flex-grow-1" style={{ maxWidth: 360 }}>
                <FieldLabel htmlFor="mail-to" help={t('help.mail.to')}>
                  {t('mail.to')}
                </FieldLabel>
                <input
                  id="mail-to"
                  type="email"
                  className={'form-control form-control-sm' + (errors.to ? ' is-invalid' : '')}
                  value={recipient}
                  disabled={locked}
                  aria-describedby={errors.to ? 'mail-to-err' : undefined}
                  onChange={(e) => {
                    setTo(e.target.value)
                    setErrors({})
                  }}
                />
              </div>
              <button
                type="button"
                className="btn btn-outline-primary btn-sm"
                disabled={locked}
                onClick={() => call('test', 'server/test', { ...form, to: recipient, lang }, t('mail.testOk'))}
              >
                {t(busy === 'test' ? 'mail.testing' : 'mail.test')}
              </button>
            </div>
            {errLine('to')}
          </>
        )}
        <div className="small mt-2" role="status" aria-label={t('mail.title')}>
          {note && <span className={note.ok ? 'text-success' : 'text-danger'}>{note.text}</span>}
        </div>
      </form>
    </details>
  )
}
