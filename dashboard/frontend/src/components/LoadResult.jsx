import { useEffect, useMemo, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { targetHost } from '../errors.js'
import { localeFor } from '../time.js'
import { zoneNames } from '../zones.js'
import LoadLive from './LoadLive.jsx'
import { formatStat } from '../viewspec/bind.js'
import { SortTh, TablePager, useTableView } from './tablekit.jsx'

const VALUES = [
  ['load.samples', 'samples', 'int'],
  ['load.errors', 'errors', 'int'],
  ['hl.errorPct', 'error_pct', 'percent'],
  ['hl.rps', 'rps', 'rate'],
  ['load.minMs', 'min_ms', 'ms'],
  ['hl.avgMs', 'avg_ms', 'ms'],
  ['load.p95', 'p95_ms', 'ms'],
  ['hl.maxMs', 'max_ms', 'ms'],
]
const PARAMS = [
  ['load.threads', 'threads'],
  ['load.rampup', 'rampup', ' s'],
  ['load.duration', 'duration', ' s'],
  ['load.zone', 'zone'],
  ['load.path', 'path'],
]

const STEP_COLUMNS = [
  { key: 'step', sortVal: (s) => s.n }, // the order of the plan
  ...['samples', 'error_pct', 'avg_ms', 'p95_ms', 'max_ms'].map((key) => ({ key, sortVal: (s) => s[key] })),
]
const STEP_FORMAT = { samples: 'int', error_pct: 'percent', avg_ms: 'ms', p95_ms: 'ms', max_ms: 'ms' }

// Values of each request of an uploaded JMeter plan over all zones.
function StepTable({ steps, target, byPage }) {
  const { t, lang } = useLang()
  const rows = useMemo(() => steps.map((s, n) => ({ ...s, n })), [steps])
  const host = targetHost(target)
  const title = t(byPage ? 'load.pages' : 'load.steps')
  const table = useTableView(rows, STEP_COLUMNS, { storeKey: 'loadsteps', printAll: true })
  return (
    <div className="mt-3" data-part="load-steps">
      <h3 className="h6 small sqa-muted text-uppercase">{title}</h3>
      <div className="table-responsive sqa-zones-scroll" role="region" aria-label={title} tabIndex={0}>
        <table className="sqa-table sqa-table--flush sqa-zones">
          <thead>
            <tr>
              {STEP_COLUMNS.map((c) => (
                <SortTh
                  key={c.key}
                  label={t(byPage && c.key === 'step' ? 'load.step.page' : 'load.step.' + c.key)}
                  colKey={c.key}
                  sort={table.sort}
                  onSort={table.toggleSort}
                />
              ))}
            </tr>
          </thead>
          <tbody>
            {table.view.map((s) => (
              <tr key={s.n}>
                <th scope="row" className="sqa-step-name" title={s.name}>
                  {s.name || t('load.stepN', { n: s.n + 1 })}
                  {host && s.path && (
                    <a
                      className="ms-2"
                      href={`https://${host}${s.path}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={t('load.openPage')}
                      aria-label={`${t('load.openPage')}: ${s.name || t('load.stepN', { n: s.n + 1 })}`}
                    >
                      <i className="bi bi-box-arrow-up-right" aria-hidden="true" />
                    </a>
                  )}
                </th>
                {STEP_COLUMNS.slice(1).map((c) => (
                  <td key={c.key}>
                    {s[c.key] == null || (c.key === 'error_pct' && !s.samples) ? '–' : formatStat(s[c.key], STEP_FORMAT[c.key], t, localeFor(lang))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <TablePager
        page={table.page}
        pageCount={table.pageCount}
        total={table.total}
        pageSize={table.pageSize}
        onPage={table.setPage}
        onPageSize={table.setPageSize}
      />
    </div>
  )
}

function Rows({ title, rows }) {
  return (
    <div className="col-md-6">
      <h3 className="h6 small sqa-muted text-uppercase">{title}</h3>
      <dl className="row small mb-0">
        {rows.map(([label, value]) => (
          <div className="col-12 d-flex justify-content-between gap-3" key={label}>
            <dt className="fw-normal sqa-muted">{label}</dt>
            <dd className="mb-1 text-end text-break">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

// Results and values of one load test. Older runs carry no values and no limit.
export default function LoadResult({ run, readOnly }) {
  const { t, lang } = useLang()
  const kpis = run.kpis || {}
  const params = kpis.params
  const plan = (params && params.plan) || ''
  const [planName, setPlanName] = useState('')
  useEffect(() => {
    if (!plan) return undefined
    let alive = true
    setPlanName('')
    // An archived or deleted recording has no name here.
    api
      .specs(false, true)
      .then((r) => {
        const hit = (r.specs || []).find((s) => s.uuid === plan)
        if (alive && hit) setPlanName(hit.name)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [plan])
  return (
    <div className="mb-3">
      <LoadLive run={kpis.zones ? run.run_uuid : ''} hideEmpty readOnly={readOnly} />
      <div className="row g-3 sqa-print-whole">
        {kpis.samples == null ? (
          <p className="small sqa-muted mb-0">{t('load.none')}</p>
        ) : (
          <Rows
            title={t('load.values')}
            rows={VALUES.filter(([, k]) => kpis[k] != null).map(([l, k, f]) => [t(l), formatStat(kpis[k], f, t, localeFor(lang))])}
          />
        )}
        {params && (
          <Rows
            title={t('load.params')}
            rows={[
              ...PARAMS.filter(([, k]) => params[k] != null && params[k] !== '').map(([l, k, u]) => [
                t(l),
                k === 'zone' ? zoneNames(t, params[k]) : params[k] + (u || ''),
              ]),
              ...(plan ? [[t('load.plan'), planName || t('load.planGone')]] : []),
            ]}
          />
        )}
      </div>
      {kpis.steps && kpis.steps.length > 0 && <StepTable steps={kpis.steps} target={run.target} byPage={kpis.by_page} />}
    </div>
  )
}
