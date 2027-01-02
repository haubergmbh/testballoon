import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { domainFrom } from '../errors.js'
import { pageRows } from '../pagelist.js'
import { runErrText } from '../runerror.js'
import ProofText from './ProofText.jsx'
import { ActionMenu, StatusMark } from './tablekit.jsx'
import { FieldLabel } from './Help.jsx'

// Domains page: the websites this dashboard tests, each with its proof of ownership (tb-uuid.txt) and its pages for the tests.
// proofFor = a domain whose run was just refused: its card comes into view. site: the website whose pages are open, '' = the list.
// onSite(domain) opens them, children are its pages.
export default function DomainsPanel({ readOnly = false, proofFor = '', site = '', onSite, children }) {
  const { t } = useLang()
  const [targets, setTargets] = useState(null)
  const [limit, setLimit] = useState(null) // how many proven domains this edition may have, null = any
  const [removing, setRemoving] = useState('')
  const [proofFile, setProofFile] = useState('tb-uuid.txt')
  const [domain, setDomain] = useState('')
  const [adding, setAdding] = useState(false)
  const [asked, setAsked] = useState(null) // { domain, token, needed }: the proof just asked for
  const [shown, setShown] = useState('') // proven domain whose proof is open
  const [pages, setPages] = useState(null)
  const [pairings, setPairings] = useState([])
  const [msg, setMsg] = useState(null)
  const [busy, setBusy] = useState(false)
  const askedRef = useRef(null)

  const loadTargets = useCallback(
    () =>
      api
        .targetList()
        .then((r) => {
          setTargets(r.targets || [])
          if (r.file) setProofFile(r.file)
          setLimit(r.limit ?? null)
        })
        .catch(() => setTargets((old) => old || [])),
    [],
  )
  useEffect(() => {
    if (site) return
    loadTargets()
    api
      .pages()
      .then(setPages)
      .catch(() => {})
    api
      .pairings()
      .then((r) => setPairings(r.pairings || []))
      .catch(() => {})
  }, [loadTargets, site])

  useEffect(() => {
    if (!proofFor) return
    api
      .targetToken(proofFor)
      .then((p) => setAsked({ ...p, needed: true }))
      .catch(() => {})
  }, [proofFor])
  useEffect(() => {
    if (asked && askedRef.current) askedRef.current.scrollIntoView({ block: 'center' })
  }, [asked])

  const act = async (fn) => {
    setBusy(true)
    setMsg(null)
    try {
      await fn()
    } catch (e) {
      setMsg({ cls: 'danger', text: runErrText(t, e && e.message) })
    } finally {
      setBusy(false)
    }
  }
  const add = (e) => {
    e.preventDefault()
    if (busy || !domain.trim()) return
    act(async () => {
      setAsked(await api.targetToken(domainFrom(domain)))
      setDomain('')
      setAdding(false)
    })
  }
  const verify = (d) =>
    act(async () => {
      const r = await api.targetVerify(d)
      setMsg(
        r.verified
          ? { cls: 'success', text: `${r.domain}: ${t('run.verified')}` }
          : { cls: 'warning', text: r.silent ? t('run.siteSilent', { domain: r.domain }) : t('run.checkFailed', { file: proofFile }) },
      )
      if (r.verified) setAsked(null)
      await loadTargets()
    })
  const remove = (d) =>
    act(async () => {
      await api.targetRemove(d)
      setRemoving('')
      setAsked(null)
      await loadTargets()
    })

  if (site)
    return (
      <div style={{ maxWidth: 860 }}>
        <button type="button" className="btn btn-link p-0 mb-2" onClick={() => onSite('')}>
          <i className="bi bi-chevron-left" aria-hidden="true"></i> {t('dom.all')}
        </button>
        <h2 className="h5 mb-3 text-break">{site}</h2>
        {children}
      </div>
    )

  const proven = (targets || []).filter((d) => d.verified_at)
  const full = limit != null && proven.length >= limit
  const list = asked && !(targets || []).some((d) => d.domain === asked.domain) ? [...(targets || []), asked] : targets || []
  const empty = targets !== null && !list.length
  const about = (d) => {
    const rows = pages?.domains?.includes(d) ? pageRows(pages, d) : null
    const paired = pairings.find((p) => p.domain === d && p.since)
    return [rows && t('pages.count', { n: rows.filter((r) => r.on).length, all: rows.length }), paired && t('dom.paired.' + paired.app)]
      .filter(Boolean)
      .join(' · ')
  }

  return (
    <div style={{ maxWidth: 860 }}>
      <div className="d-flex flex-wrap gap-2 align-items-start mb-3">
        <div className="me-auto">
          <h2 className="h5 mb-1">{t('run.domains')}</h2>
          <p className="sqa-muted mb-0">{t('dom.intro')}</p>
        </div>
        {!readOnly && !full && !adding && !empty && targets && (
          <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
            <i className="bi bi-plus-lg" aria-hidden="true"></i> {t('dom.add')}
          </button>
        )}
      </div>
      {msg && (
        <div className={`alert alert-${msg.cls} py-2`} role="status">
          {msg.text}
        </div>
      )}
      {full && !readOnly && <p className="small mb-3">{t('run.oneDomain')}</p>}
      {!readOnly && !full && (adding || empty) && (
        <form onSubmit={add} className="sqa-card p-3 mb-3">
          <FieldLabel htmlFor="rp-domain" help={t('help.domain')}>
            {t('run.domain')}
          </FieldLabel>
          <div className="d-flex flex-wrap gap-2">
            <input
              id="rp-domain"
              className="form-control sqa-grow"
              value={domain}
              placeholder="app.example.com"
              autoFocus={adding}
              onChange={(e) => setDomain(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={busy || !domain.trim()}>
              {t('dom.next')}
            </button>
            {adding && (
              <button type="button" className="btn btn-outline-secondary" onClick={() => setAdding(false)}>
                {t('trig.cancel')}
              </button>
            )}
          </div>
        </form>
      )}
      {empty && readOnly && <p className="sqa-muted">{t('run.noDomain')}</p>}
      {list.map((d) => {
        const ok = Boolean(d.verified_at)
        const mine = asked?.domain === d.domain
        const token = d.token || (mine && asked.token) || ''
        return (
          <section key={d.domain} ref={mine ? askedRef : null} className="sqa-card mb-3" aria-label={d.domain}>
            <div className="d-flex flex-wrap gap-2 gap-sm-3 align-items-center p-3">
              <i className={'bi bi-globe2 fs-5' + (ok ? '' : ' sqa-muted')} aria-hidden="true"></i>
              <div className="sqa-grow" style={{ minWidth: 0 }}>
                <div className="d-flex flex-wrap gap-2 align-items-center">
                  <strong className={'text-break' + (ok ? '' : ' sqa-muted')}>{d.domain}</strong>
                  <StatusMark status={ok ? 'passed' : 'warning'} label={t(ok ? 'run.verified' : 'run.unverified')} />
                </div>
                {d.silent && <div className="small">{t('run.silent')}</div>}
                <div className="small sqa-muted">{ok ? about(d.domain) : t('dom.unproven')}</div>
              </div>
              {ok && (
                <button type="button" className="btn btn-sm btn-outline-primary" aria-label={`${t('dom.pages')}: ${d.domain}`} onClick={() => onSite(d.domain)}>
                  {t('dom.pages')}
                </button>
              )}
              {!readOnly && (d.token || ok) && (
                <ActionMenu
                  label={t('table.more') + ' — ' + d.domain}
                  disabled={busy}
                  items={[
                    ...(ok
                      ? [
                          { icon: 'bi-arrow-repeat', label: t('dom.again'), onClick: () => verify(d.domain) },
                          ...(d.token
                            ? [{ icon: 'bi-file-earmark-text', label: t('run.getToken'), onClick: () => setShown(shown === d.domain ? '' : d.domain) }]
                            : []),
                        ]
                      : []),
                    { icon: 'bi-trash', label: t('run.remove'), danger: true, onClick: () => setRemoving(d.domain) },
                  ]}
                />
              )}
            </div>
            {removing === d.domain && (
              <div role="alert" className="border-top p-3">
                <p className="small mb-2">{t('run.removeAsk', { domain: d.domain })}</p>
                <button type="button" className="btn btn-sm btn-outline-secondary me-2" disabled={busy} onClick={() => setRemoving('')}>
                  {t('trig.cancel')}
                </button>
                <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => remove(d.domain)}>
                  {t('run.remove')}
                </button>
              </div>
            )}
            {token && (!ok || shown === d.domain) && (
              <div className="border-top p-3">
                {mine && asked.needed && (
                  <div className="alert alert-warning py-2" role="alert">
                    {t('run.proofNeeded', { domain: d.domain })}
                  </div>
                )}
                <ol className="ps-3 mb-3">
                  <li className="mb-2">
                    {t('dom.step1', { file: proofFile })}{' '}
                    <a href={`data:text/plain;charset=utf-8,${encodeURIComponent(token + '\n')}`} download={proofFile}>
                      {t('dom.download')}
                    </a>
                    <ProofText domain={d.domain} file={proofFile} token={token} />
                  </li>
                  <li>{t('dom.step2')}</li>
                </ol>
                {!readOnly && (
                  <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => verify(d.domain)}>
                    {t('run.check')}
                  </button>
                )}
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}
