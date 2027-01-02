import { useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { splitAddress, targetHost } from '../errors.js'
import { useLang } from '../i18n.js'
import { LockedHint, ProofNote, SiteOption } from './Proof.jsx'

const OTHER = 'other' // the choice of an address outside the proven domains
export const asUrl = (s) => (!s || s.includes('://') ? s || '' : `https://${s}/`)

// The address of a run on the own runner, the same in every start dialog (ui.AddressField for plugins). view: the website chosen
// on the page (its host): the run stays there and only the path can be changed. Without one: a proven domain and its path, or any
// other address; an empty value becomes the first proven domain. value is the whole address. onDomains(list) tells the dialog what is proven. Domains without a
// proof are listed but cannot be chosen. The list shows at once; old proofs are then looked for again, so that an outage is
// named here and not only after the start.
export default function AddressField({ id = 'run', value, onChange, view = '', onDomains }) {
  const { t } = useLang()
  const [domains, setDomains] = useState(null) // null = loading
  const [unproven, setUnproven] = useState([])
  const [silent, setSilent] = useState([]) // proven, but without an answer at the moment
  const [other, setOther] = useState(false)
  const now = useRef(null)
  now.current = { value, onChange, view, onDomains }

  useEffect(() => {
    if (view && targetHost(now.current.value || '') !== view) now.current.onChange(asUrl(view))
  }, [view])

  useEffect(() => {
    let alive = true
    const show = (targets) => {
      if (!alive) return
      const names = (test) => targets.filter(test).map((d) => d.domain)
      const proven = names((d) => d.verified_at)
      setUnproven(names((d) => !d.verified_at))
      setSilent(names((d) => d.verified_at && d.silent))
      const p = now.current
      setDomains(proven)
      if (p.onDomains) p.onDomains(proven)
      if (!p.view && !p.value && proven.length) p.onChange(asUrl(proven[0]))
    }
    const read = (fresh) => api.targetList(fresh).then((r) => show(r.targets || []))
    read(false)
      .catch(() => show([]))
      .then(() => alive && read(true))
      .catch(() => {}) // the list read first stays
    return () => {
      alive = false
    }
  }, [])

  if (domains === null)
    return (
      <p className="sqa-muted small mb-0" role="status">
        {t('lib.loading')}
      </p>
    )
  const parts = other ? null : splitAddress(value, view ? [view] : [...domains, ...unproven])
  const setPart = (host, path) => onChange(`https://${host}${path.startsWith('/') ? '' : '/'}${path}`)
  const choose = (d) => {
    setOther(d === OTHER)
    if (d !== OTHER) setPart(d, parts ? parts.path : '/')
  }
  const host = parts ? parts.host : targetHost(value || '')
  const lost = view ? !domains.includes(host) : unproven.includes(host)
  const listed = Boolean(view) || domains.length > 0 || unproven.length > 0
  return (
    <>
      {view && parts && (
        <div className="sqa-run-url mb-3">
          <span className="sqa-muted">{t('trig.target')}:</span> <span className="sqa-run-url-val">{host}</span>
        </div>
      )}
      {view && parts && (
        <div className="sqa-boxfield">
          <label htmlFor={id + '-path'}>{t('run.path')}</label>
          <input id={id + '-path'} className="form-control" value={parts.path} onChange={(e) => setPart(parts.host, e.target.value)} />
        </div>
      )}
      {!view && listed && (
        <div className="row g-2">
          <div className={'sqa-boxfield sqa-boxfield--site ' + (parts ? 'col-sm-7' : 'col-12')}>
            <i className="bi bi-globe2" aria-hidden="true" />
            <label htmlFor={id + '-domain'}>{t('run.domain')}</label>
            <select id={id + '-domain'} className="form-select" value={parts ? parts.host : OTHER} onChange={(e) => choose(e.target.value)}>
              {domains.map((d) => (
                <SiteOption key={d} site={d} missing={false} silent={silent.includes(d)} />
              ))}
              {unproven.map((d) => (
                <SiteOption key={d} site={d} missing locked />
              ))}
              <option value={OTHER}>{t('run.otherUrl')}</option>
            </select>
          </div>
          {parts && (
            <div className="sqa-boxfield col-sm-5">
              <label htmlFor={id + '-path'}>{t('run.path')}</label>
              <input id={id + '-path'} className="form-control" value={parts.path} onChange={(e) => setPart(parts.host, e.target.value)} />
            </div>
          )}
        </div>
      )}
      {!view && !parts && (
        <div className={listed ? 'mt-2' : ''}>
          <label className="form-label small" htmlFor={id + '-url'}>
            {t('run.url')}
          </label>
          <input
            id={id + '-url'}
            className="form-control"
            type="url"
            value={value}
            placeholder="https://app.example.com/"
            onChange={(e) => {
              setOther(true)
              onChange(e.target.value)
            }}
            required
          />
        </div>
      )}
      {lost && (
        <div className="mt-2">
          <ProofNote site={host} dialog missing />
        </div>
      )}
      <div role="status">{silent.includes(host) && <p className="small mt-2 mb-0">{t('trig.siteSilent', { domain: host })}</p>}</div>
      {!view && !lost && domains.length > 0 && unproven.length > 0 && <LockedHint />}
    </>
  )
}
