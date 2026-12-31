import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { PluginSlot } from './PluginView.jsx'
import { Light } from './ResultBlocks.jsx'
import { fmtBytes, fmtDuration, share } from '../servicestatus.js'
import { inLanguage } from '../texts.js'
import { fmtDateTime, localeFor } from '../time.js'

// Status page: state and container values of every Docker service. Only shows what a service reports.
const POLL_MS = 15000
const time = (seconds) => fmtDateTime(new Date(seconds * 1000).toISOString())

function Meter({ label, value, pct }) {
  return (
    <div className="mb-2">
      <div className="d-flex justify-content-between gap-2 small">
        <span className="sqa-muted">{label}</span>
        <span>{value}</span>
      </div>
      {pct !== null && (
        <div className="progress mt-1" style={{ height: 6 }} role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className={`progress-bar ${pct >= 90 ? 'bg-danger' : ''}`} style={{ width: `${pct}%` }}></div>
        </div>
      )}
    </div>
  )
}

function ServiceCard({ service: s }) {
  const { t, lang } = useLang()
  const locale = localeFor(lang)
  const state = ['ok', 'warn', 'down'].includes(s.state) ? s.state : 'unknown'
  const name = s.label ? inLanguage(s.label, lang) : t('st.svc.' + s.name)
  const bytes = (n) => fmtBytes(n, locale)
  const number = (n) => n.toLocaleString(locale, { maximumFractionDigits: 1 })
  const facts = [
    s.version && ['st.version', s.version],
    s.uptime_s !== undefined && ['st.uptime', fmtDuration(s.uptime_s, t)],
    s.db_size !== undefined && ['st.dbsize', bytes(s.db_size)],
  ].filter(Boolean)
  const empty = !facts.length && s.mem_used === undefined && s.cpu_pct === undefined
  return (
    <section className="sqa-card h-100" aria-label={name}>
      <div className="sqa-card-header flex-wrap gap-2">
        <h3 className="h6 mb-0">{name}</h3>
        <Light state={state} label={t('st.' + state)} />
      </div>
      <div className="sqa-card-body">
        {state !== 'ok' && s.seen && <p className="small sqa-muted mb-2">{t('st.seen', { time: time(s.seen) })}</p>}
        {s.cpu_pct !== undefined && (
          <Meter
            label={t('st.cpu')}
            pct={share(s.cpu_pct, s.cpu_limit * 100)}
            value={s.cpu_limit ? t('st.cpuOf', { pct: number(s.cpu_pct / s.cpu_limit), limit: number(s.cpu_limit) }) : `${number(s.cpu_pct)} %`}
          />
        )}
        {s.mem_used !== undefined && (
          <Meter
            label={t('st.memory')}
            pct={share(s.mem_used, s.mem_limit)}
            value={s.mem_limit ? t('st.of', { used: bytes(s.mem_used), total: bytes(s.mem_limit) }) : bytes(s.mem_used)}
          />
        )}
        {s.connections !== undefined && (
          <Meter
            label={t('st.connections')}
            pct={share(s.connections, s.connections_max)}
            value={t('st.of', { used: s.connections, total: s.connections_max })}
          />
        )}
        {facts.length > 0 && (
          <dl className="small mb-0">
            {facts.map(([key, value]) => (
              <div key={key} className="d-flex justify-content-between gap-2">
                <dt className="sqa-muted fw-normal">{t(key)}</dt>
                <dd className="mb-0 text-break text-end">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {empty && !s.seen && <p className="small sqa-muted mb-0">{t(state === 'ok' ? 'st.noValues' : 'st.noAnswer')}</p>}
      </div>
    </section>
  )
}

export default function StatusPanel() {
  const { t, lang } = useLang()
  const [data, setData] = useState(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    const load = () =>
      api
        .status()
        .then((r) => {
          if (alive) {
            setData(r)
            setFailed(false)
          }
        })
        .catch(() => {
          if (alive) {
            setData(null)
            setFailed(true)
          }
        }) // no old "running" for a dashboard that is gone
    load()
    const id = setInterval(load, POLL_MS)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [])

  const bytes = (n) => fmtBytes(n, localeFor(lang))
  return (
    <div>
      <h2 className="h5">{t('st.title')}</h2>
      <p className="small sqa-muted">
        {t('st.intro')} {data && t('st.checked', { time: time(data.checked_at) })}
      </p>
      {failed && (
        <div className="alert alert-warning py-2" role="status">
          {t('st.loadFailed')}
        </div>
      )}
      {data && (
        <div className="row g-3">
          {(data.services || []).map((s) => (
            <div key={s.name} className="col-12 col-md-6 col-xl-4">
              <ServiceCard service={s} />
            </div>
          ))}
        </div>
      )}
      {data && data.disk && (
        <div className="sqa-card mt-3">
          <div className="sqa-card-body pb-2">
            <Meter
              label={t('st.disk')}
              pct={share(data.disk.used, data.disk.total)}
              value={t('st.of', { used: bytes(data.disk.used), total: bytes(data.disk.total) })}
            />
          </div>
        </div>
      )}
      <PluginSlot name="status" />
    </div>
  )
}
