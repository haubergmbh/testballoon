import { useCallback, useEffect, useRef, useState } from 'react'
import { accessChanged } from '../accesschange.js'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { pathFor } from '../routes.js'
import { fmtDateTime } from '../time.js'
import { namesOf, pairingState } from '../versionstate.js'
import { Light } from './ResultBlocks.jsx'
import { PluginSlot } from './PluginView.jsx'
import { SiteOption, UnprovenMark } from './Proof.jsx'
import SettingsCard from './SettingsCard.jsx'
import { domainFrom } from '../errors.js'
import Help, { FieldLabel } from './Help.jsx'

const PLUGIN_PAGES = { Moodle: '/admin/settings.php?section=local_testballoon', WordPress: '/wp-admin/options-general.php?page=testballoon&tab=settings' }
const STATE_TEXT = { ok: 'conn.ok', down: 'conn.failed', unknown: 'pair.waiting' }

function CopyField({ id, label, text }) {
  const { t } = useLang()
  return (
    <div className="mb-2">
      <label className="form-label" htmlFor={id}>
        {label}
      </label>
      <div className="input-group" style={{ maxWidth: 560 }}>
        <input id={id} className="form-control font-monospace" readOnly value={text} onFocus={(e) => e.target.select()} />
        <button type="button" className="btn btn-outline-secondary" onClick={() => navigator.clipboard.writeText(text)}>
          {t('pair.copy')}
        </button>
      </div>
    </div>
  )
}

// What the website takes from here. Plugins add their own settings through the slot.
function SiteSettings({ pairing, choices, disabled, change }) {
  const { t } = useLang()
  if (!pairing.settings) return <p className="small sqa-muted mb-0">{t('pair.old')}</p>
  const app = namesOf(pairing.app, t).app
  return (
    <div className="w-100">
      {['versions', 'run_on_update'].map((name) => {
        const id = `pair-${name}-${pairing.domain}`
        return (
          <div key={name} className="form-check form-switch">
            <input
              id={id}
              className="form-check-input"
              type="checkbox"
              role="switch"
              checked={pairing.settings[name] === true}
              disabled={disabled}
              onChange={(e) => change(name, e.target.checked)}
            />
            <label className="form-check-label" htmlFor={id}>
              {t('pair.set.' + name)}
            </label>
            <Help label={t('pair.set.' + name)} text={t('help.pair.' + name, { app })} />
          </div>
        )
      })}
      <PluginSlot name="pairing-settings" pairing={pairing} choices={choices} disabled={disabled} change={change} />
      <p className="small sqa-muted mb-0 mt-2" role="status">
        {t(pairing.applied ? 'pair.applied' : 'pair.pending', { time: fmtDateTime(String(pairing.synced)) })}
      </p>
    </div>
  )
}

function PairingLight({ pairing: p }) {
  const { t } = useLang()
  const state = pairingState(p)
  const text = { ok: 'pair.since', down: 'pair.silent', unknown: 'pair.waiting' }[state]
  return <Light state={state} label={t(text, { app: namesOf(p.app, t).app, time: fmtDateTime(String(state === 'down' ? p.synced : p.since)) })} />
}

// General settings, section "Pairing": create and remove pairings with the plugin for Moodle or WordPress.
export default function Pairing({ open = false, readOnly = false }) {
  const { t } = useLang()
  const [data, setData] = useState(null)
  const [domain, setDomain] = useState('')
  const [shown, setShown] = useState(null) // { domain, code } right after creating
  const [sure, setSure] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback(
    () =>
      api
        .pairings()
        .then(setData)
        .catch(() => setError('other')),
    [],
  )
  useEffect(() => {
    load()
  }, [load])
  // Also when the website itself has paired meanwhile.
  const paired = data && data.pairings.map((p) => `${p.domain} ${p.since}`).join()
  const before = useRef(null)
  useEffect(() => {
    if (before.current !== null && before.current !== paired) accessChanged()
    before.current = paired
  }, [paired])
  // While a code is shown, look whether the website has paired.
  const connected = shown && data?.pairings.some((p) => p.domain === shown.domain && p.since)
  useEffect(() => {
    if (!shown || connected) return undefined
    const timer = setInterval(load, 4000)
    return () => clearInterval(timer)
  }, [shown, connected, load])

  const act = async (what, of, more) => {
    setBusy(true)
    setError('')
    setSure('')
    try {
      const r = await api.pairingChange(what, of, more)
      if (r.status === 'ok') {
        setShown(r.code ? { domain: r.domain || of, code: r.code } : null)
        setDomain('')
      } else setError(r.reason || 'other')
    } catch (e) {
      setError(e.message)
    }
    await load()
    setBusy(false)
  }
  const ask = (what, of, cls, label, question) => {
    const key = `${what} ${of}`
    return (
      <button type="button" className={`btn btn-sm btn-outline-${cls}`} disabled={busy} onClick={() => (sure === key ? act(what, of) : setSure(key))}>
        {t(sure === key ? question : label)}
      </button>
    )
  }

  const free = data ? data.domains.filter((d) => !data.pairings.some((p) => p.domain === d)) : []
  const chosen = free.includes(domain) ? domain : free[0]
  const states = data ? data.pairings.map((p) => pairingState(p)) : []
  const state = ['down', 'ok', 'unknown'].find((s) => states.includes(s)) // the worst news first
  const errorKey = 'pair.err.' + (['invalid_domain', 'account_unavailable', 'owner_needed', 'not_synced', 'domain_limit'].includes(error) ? error : 'other')
  return (
    <SettingsCard
      id="pairing"
      title={t('pair.title')}
      words="pairing"
      hint={t('set.hint.pairing')}
      defaultOpen={open}
      status={state ? <Light state={state} label={t(STATE_TEXT[state])} /> : data && 'none'}
    >
      <p className="sqa-muted">
        {t('pair.intro')} <PluginSlot name="pairing" />
      </p>
      {error && (
        <div className="alert alert-danger py-2" role="alert">
          {t(errorKey)}
        </div>
      )}
      {connected && (
        <div className="alert alert-success d-flex flex-wrap gap-2 align-items-center" role="status">
          <span>{t('pair.connected', { domain: shown.domain })}</span>
          <a className="btn btn-sm btn-success" href={pathFor('smoke')}>
            {t('pair.toTests')}
          </a>
        </div>
      )}
      {shown && !connected && (
        <div className="card card-body mb-3" role="status">
          <p>
            <strong>{shown.domain}</strong>: {t('pair.steps')}
          </p>
          <CopyField id="pair-url" label={t('pair.address')} text={(data && data.url) || window.location.origin} />
          <CopyField id="pair-code" label={t('pair.code')} text={shown.code} />
          <p className="small sqa-muted">{t('pair.once')}</p>
          <p className="small">
            {t('pair.openPlugin')}{' '}
            {Object.entries(PLUGIN_PAGES).map(([name, path]) => (
              <a key={name} className="me-3" href={`https://${shown.domain}${path}`} target="_blank" rel="noopener noreferrer">
                {name}
              </a>
            ))}
          </p>
          <p className="small">
            <span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />
            {t('pair.watching')}
          </p>
          <div>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                setShown(null)
                load()
              }}
            >
              {t('pair.done')}
            </button>
          </div>
        </div>
      )}
      {data && !data.pairings.length && <p className="sqa-muted">{t(data.domains.length || data.add ? 'pair.none' : 'pair.noDomain')}</p>}
      {data && data.pairings.length > 0 && (
        <ul className="list-group mb-3">
          {data.pairings.map((p) => (
            <li key={p.domain} className="list-group-item d-flex flex-wrap gap-2 justify-content-between align-items-center">
              <div className="text-break">
                {p.domain} <UnprovenMark site={p.domain} /> <PairingLight pairing={p} />
              </div>
              {!readOnly && (
                <div className="d-flex flex-wrap gap-2">
                  {ask('create', p.domain, 'secondary', 'pair.fresh', 'pair.freshSure')}
                  {ask('remove', p.domain, 'danger', 'pair.remove', 'pair.removeSure')}
                </div>
              )}
              {p.since && (
                <SiteSettings
                  pairing={p}
                  choices={data.choices}
                  disabled={busy || readOnly}
                  change={(name, value) => act('settings', p.domain, { name, value })}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && data && (data.add || chosen) && (
        <form
          className="d-flex flex-wrap gap-2 align-items-end"
          onSubmit={(e) => {
            e.preventDefault()
            act('create', data.add ? domainFrom(domain) : chosen)
          }}
        >
          <div className="flex-grow-1" style={{ maxWidth: 360 }}>
            <FieldLabel htmlFor="pair-domain" help={t('help.pair.domain')}>
              {t('pair.domain')}
            </FieldLabel>
            {data.add ? (
              <>
                <input
                  id="pair-domain"
                  className="form-control"
                  list="pair-domains"
                  required
                  placeholder="moodle.example.com"
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                />
                <datalist id="pair-domains">
                  {free.map((d) => (
                    <option key={d} value={d} />
                  ))}
                </datalist>
              </>
            ) : (
              <select id="pair-domain" className="form-select" value={chosen} onChange={(e) => setDomain(e.target.value)}>
                {free.map((d) => (
                  <SiteOption key={d} site={d} />
                ))}
              </select>
            )}
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {t('pair.create')}
          </button>
        </form>
      )}
    </SettingsCard>
  )
}
