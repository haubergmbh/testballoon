import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { byUrgency, isSelf, reasonText, stateOf, verdictOf } from '../monitorstate.js'
import { registry } from '../plugins.js'
import { requestErrText } from '../runerror.js'
import { inLanguage } from '../texts.js'
import { fmtDateTime, localeFor } from '../time.js'
import useReturns from '../usereturns.js'
import MonitorDetail, { percent } from './MonitorDetail.jsx'
import MonitorForm from './MonitorForm.jsx'
import { useProof } from '../proof.js'
import NoDomain from './NoDomain.jsx'
import { ProofNote } from './Proof.jsx'
import { Light, Verdict } from './ResultBlocks.jsx'

const POLL_MS = 15000
const FILTER_FROM = 9 // fewer checks are seen at a glance
const STATES = ['down', 'warn', 'ok', 'unknown']

// Section "Monitoring": verdict and one tile per check; a tile opens everything about its check.
export default function MonitorPanel({ readOnly = false, onOpenDomains, onOpenSettings }) {
  const { t, lang } = useLang()
  const { missing } = useProof()
  const [data, setData] = useState(null)
  const [domains, setDomains] = useState(null) // needed only to add a check
  const [failed, setFailed] = useState(false)
  const [picked, setPicked] = useState('')
  const [filter, setFilter] = useState('')
  const title = useRef(null)
  const left = useRef('') // the tile that gets the focus back
  const [form, setForm] = useState('') // '' | 'new' | 'edit'
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const returns = useReturns()
  const load = useCallback(
    (withDomains = false) =>
      api
        .monitor(withDomains)
        .then((r) => {
          setData(r)
          setFailed(false)
          if (withDomains) setDomains(r.domains || [])
        })
        .catch(() => setFailed(true)),
    [],
  )
  useEffect(() => {
    load(true)
    const id = setInterval(load, POLL_MS)
    return () => clearInterval(id)
  }, [load, returns])

  const nameOf = (c) => (isSelf(c) ? t('mon.self') : c.name || c.domain + (c.path === '/' ? '' : c.path))
  const text = (check) => {
    const { key, vars } = stateOf(check, data.now)
    const kind = registry.monitorKinds[check.kind]
    if (key === 'resting' && kind?.resting) return inLanguage(kind.resting, lang)
    return t('mon.is.' + key, { ...vars, since: vars.since ? fmtDateTime(String(vars.since)) : '', reason: reasonText(t, lang, kind, vars.reason) })
  }
  const act = async (fn) => {
    setBusy(true)
    setError('')
    try {
      await fn()
      setAsking(false)
      await load()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const checks = data ? data.checks : []
  const check = checks.find((c) => c.uuid === picked)
  const open = check ? check.uuid : ''
  useEffect(() => {
    if (open) {
      left.current = open
      title.current?.focus({ preventScroll: true })
      title.current?.scrollIntoView({ block: 'center' })
    } else if (left.current) {
      document.getElementById('check-' + left.current)?.focus()
      left.current = ''
    }
  }, [open])
  const own = checks.filter((c) => !isSelf(c)).length
  const full = data && data.max != null && own >= data.max
  const found = data && verdictOf(checks, data.now)
  const verdict = found && (own || found.total) ? found : null
  const choose = (uuid) => {
    setPicked(uuid)
    setForm('')
    setAsking(false)
    setError('')
  }
  const stateIn = (c) => stateOf(c, data.now).state
  const counts = Object.fromEntries(STATES.map((s) => [s, checks.filter((c) => stateIn(c) === s).length]))
  const many = checks.length >= FILTER_FROM
  const chosen = many && counts[filter] ? filter : ''
  const shown = data ? byUrgency(checks, data.now).filter((c) => !chosen || stateIn(c) === chosen) : []
  const saved = (uuid) => {
    choose(uuid)
    load()
  }

  const add = () => {
    setForm('new')
    setAsking(false)
    setError('')
  }
  const proven = domains?.filter((d) => !missing(d))
  const noDomain = !readOnly && !own && proven?.length === 0

  return (
    <div>
      {noDomain && !check && <NoDomain text={t('mon.noDomain')} onOpen={onOpenDomains} />}
      <h2 className="h6">{t('mon.title')}</h2>
      <p className="small sqa-muted">
        {t('mon.intro')}{' '}
        {!readOnly && onOpenSettings && (
          <button type="button" className="btn btn-link btn-sm p-0 align-baseline" onClick={onOpenSettings}>
            {t('mon.notices')}
          </button>
        )}
      </p>
      {failed && (
        <div className="alert alert-warning py-2" role="status">
          {t('mon.loadFailed')}
        </div>
      )}
      {verdict && !check && (
        <Verdict state={verdict.state} title={t('mon.v.' + verdict.key)}>
          {verdict.total > 0 && t('mon.v.count', { n: verdict.n, total: verdict.total, state: t('light.' + verdict.state) })}
        </Verdict>
      )}
      {data && form !== 'new' && !check && (
        <section className="mb-3" aria-labelledby="mon-checks">
          <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
            <h2 id="mon-checks" className="h6 mb-0">
              {t('mon.checks')}
              {data.max != null && ` · ${t('mon.of', { n: own, max: data.max })}`}
            </h2>
            {!readOnly && !full && proven?.length > 0 && (
              <button type="button" className="btn btn-sm btn-primary" onClick={add}>
                {t('mon.add')}
              </button>
            )}
          </div>
          {!own && !noDomain && <p className="mb-2">{t('mon.empty')}</p>}
          {many && (
            <div className="sqa-filter" role="group" aria-label={t('mon.filter')}>
              {['', ...STATES.filter((s) => counts[s])].map((s) => (
                <button
                  key={s}
                  type="button"
                  className={'btn btn-sm ' + (s === chosen ? 'btn-primary' : 'btn-outline-secondary')}
                  aria-pressed={s === chosen}
                  onClick={() => setFilter(s)}
                >
                  {s ? t('light.' + s) : t('mon.all')} {s ? counts[s] : checks.length}
                </button>
              ))}
            </div>
          )}
          {checks.length > 0 && (
            <ul className={'sqa-tiles sqa-tiles--checks' + (many ? ' sqa-tiles--many' : '')}>
              {shown.map((c) => (
                <li key={c.uuid}>
                  <button type="button" id={'check-' + c.uuid} className="sqa-tile" data-state={stateIn(c)} onClick={() => choose(c.uuid)}>
                    <span className="sqa-tile-head align-items-start">
                      <Light state={stateIn(c)} compact />
                      <span className="flex-grow-1" style={{ minWidth: 0 }}>
                        <strong>{nameOf(c)}</strong>
                        {(isSelf(c) || c.name) && (
                          <span className="sqa-tile-address small sqa-muted">{isSelf(c) ? t('mon.selfShort') : c.domain + (c.path === '/' ? '' : c.path)}</span>
                        )}
                      </span>
                    </span>
                    {stateIn(c) !== 'ok' && <span>{text(c)}</span>}
                    <span className="sqa-tile-foot small sqa-muted d-flex flex-wrap justify-content-between gap-2">
                      <span>{c.last_ms != null && `${Number(c.last_ms).toLocaleString(localeFor(lang))} ms`}</span>
                      <span>{t('mon.up24', { n: percent(c.up, lang) })}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {full && !readOnly && <p className="small sqa-muted mt-2 mb-0">{t('mon.full', { max: data.max })}</p>}
        </section>
      )}
      {error && (
        <div className="alert alert-warning py-2" role="alert">
          {requestErrText(t, error)}
        </div>
      )}
      {form === 'new' && <MonitorForm domains={domains || []} intervals={data.intervals} onSaved={saved} onCancel={() => setForm('')} />}
      {form !== 'new' && check && (
        <section aria-label={nameOf(check)}>
          <button type="button" className="btn btn-sm btn-outline-secondary mb-3" onClick={() => choose('')}>
            <i className="bi bi-arrow-left" aria-hidden="true"></i> {t('mon.back')}
          </button>
          <div className="d-flex flex-wrap align-items-center gap-2 mb-3">
            <h3 ref={title} tabIndex={-1} className="h6 mb-0 me-auto text-break">
              {isSelf(check) ? (
                nameOf(check)
              ) : (
                <>
                  {check.name}{' '}
                  <a className="small fw-normal" href={`https://${check.domain}${check.path}`} target="_blank" rel="noopener noreferrer">
                    {check.domain}
                    {check.path}
                  </a>
                </>
              )}
            </h3>
            {!readOnly && !form && !asking && (
              <>
                <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy} onClick={() => setForm('edit')}>
                  {t('mon.edit')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  disabled={busy}
                  onClick={() => act(() => api.monitorPause(check.uuid, !check.paused))}
                >
                  {t(check.paused ? 'mon.resume' : 'mon.pause')}
                </button>
                {!isSelf(check) && (
                  <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy} onClick={() => setAsking(true)}>
                    {t('mon.delete')}
                  </button>
                )}
              </>
            )}
          </div>
          <p className="mb-3">
            <Light state={stateIn(check)} /> {text(check)}
          </p>
          {!isSelf(check) && !check.proven && <ProofNote site={check.domain} />}
          {asking && (
            <div className="alert alert-warning" role="alert">
              <p className="mb-2">{t('mon.deleteAsk', { name: nameOf(check) })}</p>
              <button type="button" className="btn btn-sm btn-outline-secondary me-2" disabled={busy} onClick={() => setAsking(false)}>
                {t('trig.cancel')}
              </button>
              <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => act(() => api.monitorDelete(check.uuid))}>
                {t('mon.delete')}
              </button>
            </div>
          )}
          {form === 'edit' ? (
            <MonitorForm key={check.uuid} check={check} domains={[]} intervals={data.intervals} onSaved={saved} onCancel={() => setForm('')} />
          ) : (
            <MonitorDetail check={check} now={data.now} tick={data} />
          )}
        </section>
      )}
    </div>
  )
}
