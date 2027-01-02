import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { domainFrom } from '../errors.js'
import { runErrText } from '../runerror.js'
import ProofText from './ProofText.jsx'
import { ActionMenu, StatusMark } from './tablekit.jsx'
import { FieldLabel } from './Help.jsx'

// Domains page: list the run domains and prove their ownership via tb-uuid.txt.
// proofFor = a domain whose run was just refused: its proof opens right away.
export default function DomainsPanel({ readOnly = false, proofFor = '' }) {
  const { t } = useLang()
  const [targets, setTargets] = useState([])
  const [limit, setLimit] = useState(null) // how many proven domains this edition may have, null = any
  const [removing, setRemoving] = useState('')
  const [proofFile, setProofFile] = useState('tb-uuid.txt')
  const [domain, setDomain] = useState('')
  const [proof, setProof] = useState(null)
  const [msg, setMsg] = useState(null)
  const [busy, setBusy] = useState(false)
  const proofRef = useRef(null)

  const loadTargets = useCallback(
    () =>
      api
        .targetList()
        .then((r) => {
          setTargets(r.targets || [])
          if (r.file) setProofFile(r.file)
          setLimit(r.limit ?? null)
        })
        .catch(() => {}),
    [],
  )
  useEffect(() => {
    loadTargets()
  }, [loadTargets])

  useEffect(() => {
    if (!proofFor) return
    api
      .targetToken(proofFor)
      .then((p) => {
        setDomain(p.domain)
        setProof({ ...p, needed: true })
      })
      .catch(() => {})
  }, [proofFor])
  useEffect(() => {
    if (proof && proof.needed && proofRef.current) proofRef.current.scrollIntoView({ block: 'center' })
  }, [proof])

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
  const showProof = () => act(async () => setProof(await api.targetToken(domainFrom(domain))))
  const verify = (d) =>
    act(async () => {
      const r = await api.targetVerify(d)
      setMsg(
        r.verified
          ? { cls: 'success', text: `${r.domain}: ${t('run.verified')}` }
          : { cls: 'warning', text: r.silent ? t('run.siteSilent', { domain: r.domain }) : t('run.checkFailed', { file: proofFile }) },
      )
      if (r.verified) setProof(null)
      loadTargets()
    })
  const remove = (d) =>
    act(async () => {
      await api.targetRemove(d)
      setRemoving('')
      setProof(null)
      loadTargets()
    })
  const full = limit != null && targets.filter((d) => d.verified_at).length >= limit

  return (
    <div className="d-flex flex-column gap-4">
      {msg && (
        <div className={`alert alert-${msg.cls} py-2 mb-0`} role="status">
          {msg.text}
        </div>
      )}
      <section>
        <h2 className="h5">{t('run.domains')}</h2>
        <p className="small sqa-muted">{t('run.domainsHelp', { file: proofFile })}</p>
        {full && <p className="small mb-2">{t('run.oneDomain')}</p>}
        {!readOnly && !full && (
          <div className="row g-2 align-items-end mb-2">
            <div className="col-12 col-md-6">
              <FieldLabel htmlFor="rp-domain" className="small" help={t('help.domain')}>
                {t('run.domain')}
              </FieldLabel>
              <input
                id="rp-domain"
                className="form-control"
                value={domain}
                placeholder="app.example.com"
                onChange={(e) => {
                  setDomain(e.target.value)
                  setProof(null)
                }}
              />
            </div>
            <div className="col-auto">
              <button className="btn btn-outline-primary" disabled={busy || !domain.trim()} onClick={showProof}>
                {t('run.getToken')}
              </button>
            </div>
          </div>
        )}
        {proof && (
          <div ref={proofRef} className="border rounded p-2 mb-2 small">
            {proof.needed && (
              <div className="alert alert-warning py-2 mb-2" role="alert">
                {t('run.proofNeeded', { domain: proof.domain })}
              </div>
            )}
            <div className="sqa-muted">{t('run.proofSteps', { file: proof.file })}</div>
            <ProofText {...proof} />
            <button className="btn btn-sm btn-primary mt-2" disabled={busy} onClick={() => verify(proof.domain)}>
              {t('run.check')}
            </button>
          </div>
        )}
        {targets.length > 0 && (
          <div className="sqa-card sqa-card--table">
            <table className="sqa-table sqa-stack">
              <thead>
                <tr>
                  <th scope="col">{t('run.domain')}</th>
                  <th scope="col">{t('run.status')}</th>
                  <td></td>
                </tr>
              </thead>
              <tbody>
                {targets.map((d) => (
                  <tr key={d.domain}>
                    <td>
                      <strong>{d.domain}</strong>
                      {d.token && (
                        <div className="fw-normal">
                          <ProofText domain={d.domain} file={proofFile} token={d.token} />
                        </div>
                      )}
                    </td>
                    <td>
                      <StatusMark status={d.verified_at ? 'passed' : ''} label={t(d.verified_at ? 'run.verified' : 'run.unverified')} />
                      {d.silent && <span className="small sqa-muted d-block">{t('run.silent')}</span>}
                    </td>
                    <td className="sqa-row-actions">
                      {!readOnly &&
                        (removing === d.domain ? (
                          <div role="alert" className="sqa-row-ask">
                            <p className="small mb-2">{t('run.removeAsk', { domain: d.domain })}</p>
                            <button type="button" className="btn btn-sm btn-outline-secondary me-2" disabled={busy} onClick={() => setRemoving('')}>
                              {t('trig.cancel')}
                            </button>
                            <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => remove(d.domain)}>
                              {t('run.remove')}
                            </button>
                          </div>
                        ) : (
                          <>
                            <button type="button" className="sqa-text-btn" disabled={busy} onClick={() => verify(d.domain)}>
                              {t('run.check')}
                            </button>
                            <ActionMenu
                              label={t('table.more') + ' — ' + d.domain}
                              disabled={busy}
                              items={[{ icon: 'bi-trash', label: t('run.remove'), danger: true, onClick: () => setRemoving(d.domain) }]}
                            />
                          </>
                        ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
