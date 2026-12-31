import { useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { splitAddress } from '../errors.js'
import { useLang } from '../i18n.js'

const OTHER = 'other' // the choice of an address outside the proven domains
export const asUrl = (s) => (!s || s.includes('://') ? s || '' : `https://${s}/`)

// The address of a run on the own runner, the same in every start dialog (ui.AddressField for plugins): a proven
// domain and its path, or any other address. value is the whole address; an empty one becomes view (host of the site the
// page shows) if it is proven, else the first proven domain. onDomains(list) tells the dialog what is proven.
export default function AddressField({ id = 'run', value, onChange, view = '', onDomains }) {
  const { t } = useLang()
  const [domains, setDomains] = useState(null) // null = loading
  const [other, setOther] = useState(false)
  const now = useRef(null)
  now.current = { value, onChange, view, onDomains }

  useEffect(() => {
    let alive = true
    api
      .targetList()
      .then((r) => (r.targets || []).filter((d) => d.verified_at).map((d) => d.domain))
      .catch(() => [])
      .then((proven) => {
        if (!alive) return
        const p = now.current
        setDomains(proven)
        if (p.onDomains) p.onDomains(proven)
        if (!p.value && proven.length) p.onChange(asUrl(proven.includes(p.view) ? p.view : proven[0]))
      })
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
  const parts = other ? null : splitAddress(value, domains)
  const setPart = (host, path) => onChange(`https://${host}${path.startsWith('/') ? '' : '/'}${path}`)
  const choose = (d) => {
    setOther(d === OTHER)
    if (d !== OTHER) setPart(d, parts ? parts.path : '/')
  }
  return (
    <>
      {domains.length > 0 && (
        <div className="row g-2">
          <div className={'sqa-boxfield sqa-boxfield--site ' + (parts ? 'col-sm-7' : 'col-12')}>
            <i className="bi bi-globe2" aria-hidden="true" />
            <label htmlFor={id + '-domain'}>{t('run.domain')}</label>
            <select id={id + '-domain'} className="form-select" value={parts ? parts.host : OTHER} onChange={(e) => choose(e.target.value)}>
              {domains.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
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
      {!parts && (
        <div className={domains.length ? 'mt-2' : ''}>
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
    </>
  )
}
