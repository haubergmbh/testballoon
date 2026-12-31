import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { bands, isSelf, pointsOf, reasonText } from '../monitorstate.js'
import { registry } from '../plugins.js'
import { fmtDuration } from '../servicestatus.js'
import { inLanguage } from '../texts.js'
import { fmtDateTime, fmtShort, localeFor } from '../time.js'
import EChart from './EChart.jsx'
import { Block, Light, PartCards } from './ResultBlocks.jsx'

const RANGES = ['day', 'week', 'month']

export function percent(value, lang) {
  // Never round an outage away: 99.996 % is not 100 %.
  return value == null ? '—' : (Math.floor(value * 100) / 100).toLocaleString(localeFor(lang), { maximumFractionDigits: 2 }) + ' %'
}

function TimeChart({ data, range, now }) {
  const { t } = useLang()
  const at = (p) => p.t * 1000
  const { down, gaps } = bands(data.points, data.step, data.outages, now)
  const areas = [...gaps.map(([a, b]) => ({ a, b, color: 'var(--tb-chart-gap)' })), ...down.map(([a, b]) => ({ a, b, color: 'var(--tb-chart-outage)' }))]
  const last = [...data.points].reverse().find((p) => p.ms != null)
  const line = (name, key, style) => ({ name, type: 'line', showSymbol: false, connectNulls: false, data: data.points.map((p) => [at(p), p[key]]), ...style })
  const option = {
    grid: { left: 56, right: 16, top: 36, bottom: 32 },
    legend: { top: 0, data: [t('mon.timeAvg'), t('mon.timeMax')] },
    tooltip: {
      trigger: 'axis',
      valueFormatter: (v) => (v == null ? t('mon.noData') : `${v} ms`),
      axisPointer: { label: { formatter: ({ value }) => fmtShort(new Date(value).toISOString()) } },
    },
    xAxis: { type: 'time', axisLabel: { hideOverlap: true, formatter: (v) => fmtShort(new Date(v).toISOString()).split(', ')[range === 'day' ? 1 : 0] } },
    yAxis: { type: 'value', name: 'ms', min: 0 },
    color: ['var(--tb-primary)', 'var(--tb-chart-second)'],
    series: [
      line(t('mon.timeAvg'), 'ms', { markArea: { silent: true, data: areas.map(({ a, b, color }) => [{ xAxis: a, itemStyle: { color } }, { xAxis: b }]) } }),
      line(t('mon.timeMax'), 'max', { lineStyle: { type: 'dashed', width: 1 } }),
    ],
  }
  return (
    <>
      <EChart title={t('mon.chartAlt', { range: t('mon.' + range), last: last ? last.ms : '—', n: down.length })} option={option} height={260} notMerge />
      <div className="d-flex gap-3 small sqa-muted">
        <span>
          <i className="sqa-swatch" style={{ background: 'var(--tb-chart-outage)' }}></i> {t('mon.outage')}
        </span>
        <span>
          <i className="sqa-swatch" style={{ background: 'var(--tb-chart-gap)' }}></i> {t('mon.noData')}
        </span>
      </div>
    </>
  )
}

// Availability, response time and outages of one check. tick: changes when the list was loaded again.
export default function MonitorDetail({ check, now, tick }) {
  const { t, lang } = useLang()
  const [range, setRange] = useState('day')
  const [data, setData] = useState(null)
  const { uuid } = check
  useEffect(() => {
    setData(null)
  }, [uuid, range])
  useEffect(() => {
    let alive = true
    api
      .monitorHistory(uuid, range)
      .then((r) => {
        if (alive) setData(r)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [uuid, range, tick])
  const kind = registry.monitorKinds[check.kind]
  const outcome = ({ key, vars }) => {
    if (vars.reason) return reasonText(t, lang, kind, vars.reason) + (vars.reason === 'status' && vars.status ? ` (HTTP ${vars.status})` : '')
    if (key === 'answer') return vars.status ? `HTTP ${vars.status}` : ''
    if (key === 'time') return vars.ms == null ? '' : t('mon.r.ms', vars)
    return key === 'cert' && vars.n != null ? t('mon.certDays', vars) : ''
  }
  return (
    <>
      {isSelf(check) && (
        <p className="sqa-muted" role="note">
          {t('mon.selfHint')}
        </p>
      )}
      <Block title={t('mon.points')} hint={check.last_at ? `${t('mon.lastAt')}: ${fmtDateTime(String(check.last_at))}` : ''}>
        <table className="sqa-table sqa-table--flush">
          <thead>
            <tr>
              <th scope="col">{t('chk.what')}</th>
              <th scope="col">{t('chk.outcome')}</th>
            </tr>
          </thead>
          <tbody>
            {pointsOf(check, now, kind?.reasons).map((p) => (
              <tr key={p.key}>
                <td className="text-break">{p.key === 'kind' ? inLanguage(kind?.label, lang) || check.kind : t('mon.c.' + p.key, p.vars)}</td>
                <td>
                  <Light state={p.state} />
                  {outcome(p) && <div className="small sqa-muted">{outcome(p)}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Block>
      <Block title={t('mon.up')} hint={t('mon.upHint')}>
        <PartCards parts={RANGES.map((r) => ({ key: r, label: t('mon.' + r), value: data ? percent(data.up[r], lang) : '…' }))} />
      </Block>
      <section className="sqa-card mb-3">
        <div className="sqa-card-header flex-wrap gap-2">
          <h4 className="h6 sqa-muted small mb-0">{t('mon.time')}</h4>
          <div className="btn-group btn-group-sm" role="group" aria-label={t('mon.range')}>
            {RANGES.map((r) => (
              <button
                key={r}
                type="button"
                className={'btn btn-outline-secondary' + (r === range ? ' active' : '')}
                aria-pressed={r === range}
                onClick={() => setRange(r)}
              >
                {t('mon.' + r)}
              </button>
            ))}
          </div>
        </div>
        <div className="sqa-card-body">
          {!data ? (
            <p className="sqa-muted mb-0">…</p>
          ) : data.points.some((p) => p.n) ? (
            <TimeChart data={data} range={range} now={now} />
          ) : (
            <p className="sqa-muted mb-0">{t('mon.noData')}</p>
          )}
        </div>
      </section>
      <Block title={t('mon.outages')}>
        {data && !data.outages.length && <p className="sqa-muted mb-0">{t('mon.noOutages')}</p>}
        {data && data.outages.length > 0 && (
          <div className="table-responsive">
            <table className="sqa-table sqa-table--flush">
              <thead>
                <tr>
                  <th>{t('mon.from')}</th>
                  <th>{t('mon.duration')}</th>
                  <th>{t('mon.why')}</th>
                </tr>
              </thead>
              <tbody>
                {data.outages.map((o) => (
                  <tr key={o.started_at}>
                    <td>{fmtDateTime(String(o.started_at))}</td>
                    <td>
                      {fmtDuration(Math.max(0, (o.ended_at || now) - o.started_at), t)}
                      {!o.ended_at && ` (${t('mon.ongoing')})`}
                      {o.ended_at && !o.recovered && <div className="small sqa-muted">{t('mon.cut')}</div>}
                    </td>
                    <td>{reasonText(t, lang, kind, o.reason)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Block>
    </>
  )
}
