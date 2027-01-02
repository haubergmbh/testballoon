import { useCallback, useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { noticeErr } from '../noticetexts.js'
import { fmtDateTime } from '../time.js'
import MailServer from './MailServer.jsx'
import { ConnectionLight } from './ResultBlocks.jsx'
import SettingsCard from './SettingsCard.jsx'
import { FieldLabel } from './Help.jsx'

const STATUS = ['sent', 'failed', 'daily_limit']

// General settings: who gets a mail, and what was sent.
export default function Notices({ open = false, readOnly = false, accountEmail = '' }) {
  const { t, lang } = useLang()
  const [data, setData] = useState(null)
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const load = useCallback(
    () =>
      api
        .notices()
        .then((d) => {
          setData(d)
          return d
        })
        .catch(() => setMsg({ cls: 'danger', text: noticeErr(t, 'other') })),
    [t],
  )
  useEffect(() => {
    load()
  }, [load])

  const act = async (what, body, ok) => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await api.noticeChange(what, body)
      if (r.status === 'sent' || r.status === 'ok') setMsg(ok ? { cls: 'success', text: ok } : null)
      else setMsg({ cls: 'danger', text: noticeErr(t, r.status) })
      setEmail('')
    } catch (e) {
      setMsg({ cls: 'danger', text: noticeErr(t, e.message) })
    }
    await load()
    setBusy(false)
  }

  return (
    <SettingsCard
      title={t('note.title')}
      words="notices"
      hint={t('set.hint.notices')}
      defaultOpen={open}
      status={data?.server && (data.server.host ? <ConnectionLight works={data.server.works} failed={data.server.failed} /> : 'none')}
    >
      <p className="sqa-muted">{t(data?.tests ? 'note.introTests' : 'note.intro')}</p>
      {msg && (
        <div className={`alert alert-${msg.cls} py-2`} role="status">
          {msg.text}
        </div>
      )}
      {data && (
        <>
          {data.missing && (
            <div className="alert alert-warning py-2" role="alert">
              {noticeErr(t, data.missing)}
            </div>
          )}
          {data.server && (
            <MailServer server={data.server} accountEmail={accountEmail} readOnly={readOnly} onChange={() => load().then((d) => d && d.server)} />
          )}
          {!data.recipients.length && <p className="sqa-muted">{t('note.none')}</p>}
          {data.recipients.length > 0 && (
            <ul className="list-group mb-3">
              {data.recipients.map((r) => (
                <li key={r.uuid} className="list-group-item d-flex flex-wrap gap-2 justify-content-between align-items-center">
                  <div className="text-break">
                    {r.email}{' '}
                    <span className={'badge text-bg-' + (r.confirmed ? 'success' : 'secondary')}>
                      {t(r.confirmed ? 'note.confirmed' : r.expired ? 'note.expired' : 'note.waiting')}
                    </span>
                  </div>
                  {!readOnly && (
                    <div className="d-flex gap-2">
                      {!r.confirmed && !data.missing && (
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-secondary"
                          disabled={busy}
                          onClick={() => act('resend', { uuid: r.uuid }, t('note.sent'))}
                        >
                          {t('note.again')}
                        </button>
                      )}
                      <button type="button" className="btn btn-sm btn-outline-danger" disabled={busy} onClick={() => act('remove', { uuid: r.uuid })}>
                        {t('note.remove')}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!readOnly && !data.missing && data.recipients.length < data.max && (
            <form
              className="d-flex flex-wrap gap-2 align-items-end mb-3"
              onSubmit={(e) => {
                e.preventDefault()
                act('add', { email, lang }, t('note.sent'))
              }}
            >
              <div className="flex-grow-1" style={{ maxWidth: 360 }}>
                <FieldLabel htmlFor="note-email" help={t('help.notices.email')}>
                  {t('note.email')}
                </FieldLabel>
                <input id="note-email" type="email" required className="form-control" value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {t('note.add')}
              </button>
            </form>
          )}
          {data.log.length > 0 && (
            <details>
              <summary>{t('note.log')}</summary>
              <ul className="list-unstyled small mt-2 mb-0">
                {data.log.map((l, i) => (
                  <li key={i}>
                    {fmtDateTime(String(l.at))}: {t('note.event.' + l.event)}, {l.recipient},{' '}
                    {t('note.status.' + (STATUS.includes(l.status) ? l.status : 'failed'))}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </SettingsCard>
  )
}
