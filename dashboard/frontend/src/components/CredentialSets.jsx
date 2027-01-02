import { useEffect, useId, useRef, useState } from 'react'
import { accessChanged } from '../accesschange.js'
import { api } from '../api.js'
import { isAway, loadWhenBack } from '../whenback.js'
import { useLang } from '../i18n.js'
import { FieldLabel } from './Help.jsx'
import { optionalText } from '../texts.js'
import { ActionMenu } from './tablekit.jsx'

// Stored logins for the tests, and the only way to test as an administrator. The server seals the password and never returns
// it. target_app names the login form.
const EMPTY = { label: '', username: '', password: '', target_app: '', domain: null } // domain null = not touched: the only website
const TARGET_APPS = ['', 'moodle', 'wordpress']

function targetLabel(t, v) {
  if (v === '') return t('cred.appDefault')
  return { moodle: 'Moodle', wordpress: 'WordPress' }[v] || v
}

// onSets: gets the list whenever it was loaded.
export default function CredentialSets({ onSets }) {
  const { t } = useLang()
  const id = useId()
  const [sets, setSets] = useState(null) // null = loading
  const [form, setForm] = useState(EMPTY)
  const [sites, setSites] = useState([]) // the websites of this dashboard
  const [waiting, setWaiting] = useState(false)
  const stop = useRef(null)
  const [limit, setLimit] = useState(null) // accounts this edition stores; null = any number
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')

  const load = () => {
    setSets(null)
    setWaiting(false)
    stop.current?.()
    stop.current = loadWhenBack(() => api.sqaCredList(), {
      onData: (r) => {
        setWaiting(!!r.offline)
        const list = Array.isArray(r.sets) ? r.sets : []
        setSets(list)
        setLimit(r.limit ?? null)
        setSites(Array.isArray(r.sites) ? r.sites : [])
        if (onSets) onSets(list)
      },
      onWait: () => setWaiting(true),
      onFail: () => {
        setWaiting(false)
        setSets([])
      },
    })
  }
  useEffect(() => {
    load()
    return () => stop.current?.()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- once

  const domain = form.domain ?? (sites.length === 1 ? sites[0] : '')

  const save = () => {
    const label = (form.label || '').trim()
    if (!label || !/^[A-Za-z0-9_-]+$/.test(label)) {
      setErrors({ label: 'invalid' })
      return
    }
    setBusy(true)
    setErrors({})
    setFormError('')
    api
      .sqaCredWrite(label, form.username, form.password, form.target_app, domain.trim())
      .then((r) => {
        if (r.status === 'ok') {
          setForm(EMPTY)
          load()
          accessChanged()
        } else if (r.status === 'invalid') {
          setErrors(r.errors || {})
        } else {
          setFormError(t({ cred_key_missing: 'cred.keyMissing', cred_limit: 'cred.err.limit' }[r.reason] || 'cred.saveFailed'))
        }
      })
      .catch((e) => setFormError(t(isAway(e) ? 'rs.saveAway' : 'cred.saveFailed')))
      .finally(() => setBusy(false))
  }

  const remove = (label) => {
    setBusy(true)
    api
      .sqaCredDelete(label)
      .then(() => {
        load()
        accessChanged()
      })
      .catch(() => {})
      .finally(() => setBusy(false))
  }

  // Prefill the add-form from an existing set (edit = re-save the same label; password blank keeps the stored one).
  const edit = (set) => setForm({ label: set.label, username: set.username || '', password: '', target_app: set.target_app || '', domain: set.domain || null })

  const errLine = (f) => (errors[f] ? <div className="text-danger small mt-1">{optionalText(t, 'cred.err.' + errors[f], t('rs.errInvalid'))}</div> : null)

  const full = limit !== null && sets !== null && sets.length >= limit && !sets.some((s) => s.label === form.label.trim())

  return (
    <div>
      <p className="sqa-muted small">{t('cred.intro')}</p>

      {waiting && (
        <p className="sqa-muted" role="status">
          {t('rs.away')}
        </p>
      )}
      {sets === null ? (
        !waiting && <p className="sqa-muted mb-3">{t('runs.loading')}</p>
      ) : sets.length === 0 ? (
        !waiting && <p className="sqa-muted mb-3">{t('cred.empty')}</p>
      ) : (
        <table className="sqa-table sqa-stack sqa-table--flush mb-3">
          <thead>
            <tr>
              <th scope="col">{t('cred.label')}</th>
              <th scope="col">{t('cred.domain')}</th>
              <th scope="col">{t('cred.username')}</th>
              <th scope="col">{t('cred.targetApp')}</th>
              <th scope="col">{t('cred.password')}</th>
              <td></td>
            </tr>
          </thead>
          <tbody>
            {sets.map((s) => (
              <tr key={s.label}>
                <td>
                  <strong>{s.label}</strong>
                </td>
                <td>{s.domain === '' ? <span className="text-danger">{t('cred.noDomain')}</span> : s.domain || '—'}</td>
                <td>{s.username}</td>
                <td>{targetLabel(t, s.target_app || '')}</td>
                <td className="sqa-wide">{t(s.has_password ? 'cred.stored' : 'cred.missing')}</td>
                <td className="sqa-row-actions">
                  <ActionMenu
                    label={t('table.more') + ' — ' + s.label}
                    disabled={busy}
                    items={[
                      { icon: 'bi-pencil', label: t('cred.edit'), onClick: () => edit(s) },
                      { icon: 'bi-trash', label: t('cred.delete'), danger: true, onClick: () => remove(s.label) },
                    ]}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3 className="h6 sqa-muted text-uppercase small">{t('cred.add')}</h3>
      <div className="row g-2">
        <div className="col-sm-4">
          <FieldLabel htmlFor={id + 'label'} help={t('help.cred.label')}>
            {t('cred.label')}
          </FieldLabel>
          <input
            id={id + 'label'}
            type="text"
            className="form-control"
            value={form.label}
            placeholder={t('cred.labelExample')}
            onChange={(e) => setForm({ ...form, label: e.target.value })}
          />
          {errLine('label')}
        </div>
        <div className="col-sm-4">
          <FieldLabel htmlFor={id + 'domain'} help={t('help.cred.domain')}>
            {t('cred.domain')}
          </FieldLabel>
          <input
            id={id + 'domain'}
            type="text"
            className="form-control"
            list={id + 'sites'}
            value={domain}
            placeholder="www.example.com"
            onChange={(e) => setForm({ ...form, domain: e.target.value })}
          />
          <datalist id={id + 'sites'}>
            {sites.map((d) => (
              <option key={d} value={d} />
            ))}
          </datalist>
          {errLine('domain')}
        </div>
        <div className="col-sm-4">
          <FieldLabel htmlFor={id + 'username'} help={t('help.cred.username')}>
            {t('cred.username')}
          </FieldLabel>
          <input
            id={id + 'username'}
            type="text"
            className="form-control"
            value={form.username}
            onChange={(e) => setForm({ ...form, username: e.target.value })}
          />
          {errLine('username')}
        </div>
        <div className="col-sm-4">
          <FieldLabel htmlFor={id + 'password'} help={t('help.cred.password')}>
            {t('cred.password')}
          </FieldLabel>
          <input
            id={id + 'password'}
            type="password"
            className="form-control"
            autoComplete="new-password"
            value={form.password}
            placeholder={t('cred.pwKeep')}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
          {errLine('password')}
        </div>
        <div className="col-sm-4">
          <FieldLabel htmlFor={id + 'targetApp'} help={t('help.cred.targetApp')}>
            {t('cred.targetApp')}
          </FieldLabel>
          <select id={id + 'targetApp'} className="form-select" value={form.target_app} onChange={(e) => setForm({ ...form, target_app: e.target.value })}>
            {TARGET_APPS.map((a) => (
              <option key={a || 'default'} value={a}>
                {targetLabel(t, a)}
              </option>
            ))}
          </select>
          {errLine('target_app')}
        </div>
      </div>
      <div className="d-flex align-items-center mt-2">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || full} onClick={save}>
          {busy ? t('rs.saving') : t('cred.save')}
        </button>
        {full && !formError && <span className="small sqa-muted ms-2">{t('cred.err.limit')}</span>}
        {formError && <span className="text-danger small ms-2">{formError}</span>}
      </div>
    </div>
  )
}
