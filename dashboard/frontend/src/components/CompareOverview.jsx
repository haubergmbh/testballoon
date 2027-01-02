import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { clock } from '../loadlive.js'
import { fmtDateTime, localeFor } from '../time.js'
import { diffChecks, overviewBars, responseLine } from '../viewspec/compareoverview.js'
import { zoneLinesOption } from '../viewspec/charts.js'
import { BigLight, Block, Light } from './ResultBlocks.jsx'
import EChart from './EChart.jsx'
import { runView } from './RunLight.jsx'

const MAX_TESTS = 12
const WEIGHT = { ok: 0, warn: 1, down: 2 }
const TAGS = { fixed: 'text-bg-success', broken: 'text-bg-danger' }
const COLORS = { A: 'var(--tb-primary)', B: 'var(--tb-zone-1)' }

const Letter = ({ of, first }) => <span className={'badge ' + (first ? 'sqa-badge-base' : 'text-bg-secondary')}>{of}</span>

// Only the icon on a phone, so that both runs and the change fit next to each other.
const Result = ({ of }) => (
  <>
    <span className="d-sm-none">
      <Light state={of.light} label={of.label} compact />
    </span>
    <span className="d-none d-sm-inline">
      <Light state={of.light} label={of.label} />
    </span>
  </>
)

function Bars({ bars, letters }) {
  return (
    <div className="sqa-glance-bars">
      {bars.map((row) => (
        <div key={row.key}>
          <div className="small fw-semibold">{row.label}</div>
          {[row.a, row.b].map((bar, i) => (
            <div key={letters[i]} className="sqa-glance-bar">
              <span className="small sqa-muted">{letters[i]}</span>
              <span className="sqa-glance-track" aria-hidden="true">
                <i data-state={bar.state} style={{ width: `${bar.width}%` }}></i>
              </span>
              <span className="fw-semibold">{bar.value}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

// Both load tests over time in one chart. Runs without live values have none.
function Curves({ runs, letters }) {
  const { t, lang } = useLang()
  const [lines, setLines] = useState(null)
  const ids = runs.map((r) => r.run_uuid).join()
  useEffect(() => {
    let current = true
    setLines(null)
    Promise.all(ids.split(',').map((id) => api.loadLive(id, -1)))
      .then((live) => {
        if (current) setLines(live.map((l) => responseLine(l.samples)))
      })
      .catch(() => {}) // an older run keeps its bars
    return () => {
      current = false
    }
  }, [ids])
  if (!lines || lines.some((l) => l.length < 2)) return null
  const number = (v) => Number(v).toLocaleString(localeFor(lang), { maximumFractionDigits: 0 })
  const names = { A: letters[0], B: letters[1] }
  return (
    <div className="mt-3" data-part="curves">
      <h3 className="h6 small mb-1">{t('cmp.o.curves')}</h3>
      <ul className="list-inline small mb-1">
        {['A', 'B'].map((k, i) => (
          <li key={k} className="list-inline-item">
            <span className="sqa-glance-dot" style={{ background: COLORS[k] }} aria-hidden="true"></span> {names[k]} · {fmtDateTime(runs[i].created_at)}
          </li>
        ))}
      </ul>
      <EChart
        title={t('cmp.o.curves')}
        height={220}
        option={zoneLinesOption(
          { A: lines[0], B: lines[1] },
          { names, colors: COLORS, unit: ' ms', duration: Math.max(...lines.map((l) => l.at(-1)[0])), clock, number },
        )}
      />
    </div>
  )
}

function Tests({ rows, letters }) {
  const { t } = useLang()
  const [all, setAll] = useState(false)
  return (
    <div className="mt-3" data-part="tests">
      <div className="table-responsive">
        <table className="sqa-table sqa-table--flush">
          <thead>
            <tr>
              <th>{t('cmp.o.test')}</th>
              <th>{letters[0]}</th>
              <th>{letters[1]}</th>
              <th>{t('cmp.o.change')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={row.id} className={all || i < MAX_TESTS ? '' : 'd-none d-print-table-row'}>
                <td>
                  {row.title}
                  {row.sub && <div className="small sqa-muted">{row.sub}</div>}
                </td>
                <td>
                  <Result of={row.a} />
                </td>
                <td>
                  <Result of={row.b} />
                </td>
                <td>{TAGS[row.change] && <span className={'badge ' + TAGS[row.change]}>{t('cmp.o.' + row.change)}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!all && rows.length > MAX_TESTS && (
        <button type="button" className="btn btn-link btn-sm p-0" onClick={() => setAll(true)}>
          {t('cmp.showAll', { n: rows.length })}
        </button>
      )}
    </div>
  )
}

// At a glance: the baseline and the newest other run with their traffic lights, one sentence and their values as bars.
// runs and findings: [baseline, other]; letters: their names in the comparison; diff: the causes (diffCauses) or null.
export default function CompareOverview({ section, runs, findings, letters, diff }) {
  const { t, lang } = useLang()
  const [checks, setChecks] = useState(null)
  const ids = section === 'smoke' ? runs.map((r) => r.run_uuid).join() : ''
  useEffect(() => {
    setChecks(null)
    if (!ids) return undefined
    let current = true
    Promise.all(ids.split(',').map((id) => api.checks(id)))
      .then((list) => {
        if (current) setChecks(list.map((r) => r.checks))
      })
      .catch(() => {}) // the bars stay
    return () => {
      current = false
    }
  }, [ids])

  const views = runs.map((r, i) => runView(r, findings[i], { t, lang }))
  const [a, b] = views
  const tests = checks && checks.every(Array.isArray) ? diffChecks(runs[0], runs[1], checks[0], checks[1], t) : []
  const known = a.state in WEIGHT && b.state in WEIGHT
  const step = known ? Math.sign(WEIGHT[a.state] - WEIGHT[b.state]) : 0
  const count = (change) => tests.filter((r) => r.change === change).length
  const changes = tests.length ? [count('fixed'), count('broken')] : diff ? [diff.fixed.length, diff.added.length] : null
  return (
    <Block title={t('cmp.o.title')} part="overview">
      <div className="sqa-glance">
        <div className="sqa-glance-lights">
          {views.map((v, i) => (
            <div key={letters[i]} className="sqa-glance-run">
              <div className="small sqa-muted">
                <Letter of={letters[i]} first={i === 0} /> {fmtDateTime(runs[i].created_at)}
              </div>
              <BigLight state={v.state} />
            </div>
          ))}
          <i className="bi bi-arrow-right sqa-glance-arrow" aria-hidden="true"></i>
        </div>
        <Bars bars={overviewBars(a, b)} letters={letters} />
      </div>
      <p className="mb-0 mt-3">
        <strong>
          {known && t(step > 0 ? 'cmp.o.up' : step < 0 ? 'cmp.o.down' : 'cmp.o.same', { a: t('light.' + a.state), b: t('light.' + b.state) })} {b.headline}.
        </strong>{' '}
        {changes && t(tests.length ? 'cmp.o.sumTests' : 'cmp.o.sumFindings', { f: changes[0], n: changes[1] })}
      </p>
      {section === 'load' && <Curves runs={runs} letters={letters} />}
      {tests.length > 0 && <Tests rows={tests} letters={letters} />}
    </Block>
  )
}
