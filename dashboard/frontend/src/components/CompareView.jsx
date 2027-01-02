import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api.js'
import { runAddress } from '../site.js'
import { useLang } from '../i18n.js'
import { fmtDateTime, fmtDur, fmtParts } from '../time.js'
import { aiErrText } from '../runerror.js'
import { testLabel } from '../runtests.js'
import { stoppedText } from '../checks.js'
import { diffCauses } from '../viewspec/compareoverview.js'
import { FINDING_SUITES, VISUAL_SUITES } from '../viewspec/capabilities.js'
import { SEVERITY_ORDER } from '../viewspec/severity.js'
import { VERDICT_BADGE, compareScore, isPartial, metricRows, newestOther, orderRuns, paramsDiffer } from '../viewspec/compare.js'
import { registry } from '../plugins.js'
import AiProgress, { aiRunning } from './AiProgress.jsx'
import { AiEvalEntry } from './AiEval.jsx'
import { PluginSlot } from './PluginView.jsx'
import CompareOverview from './CompareOverview.jsx'
import ScreenshotCompare from './ScreenshotCompare.jsx'
import { optionalText } from '../texts.js'

// A comparison of 2 to 5 runs as a page of its own. source is {runs: [uuid]} for a new comparison or
// {uuid} for a saved one. The oldest run is the baseline until the user picks another; the result and the findings
// judge the newest of the other runs against it.
// A plugin may ask an AI for an evaluation (slot compare-ai); stored evaluations stay readable without it. Slot compare-bar:
// next to the back button, for plugins that export the comparison.

const LETTERS = ['A', 'B', 'C', 'D', 'E']
const uuidsOf = (runs) => runs.map((r) => r.run_uuid)

function defaultName(t, runs) {
  const [a, b] = [fmtParts(runs[0].created_at), fmtParts(newestOther(runs).created_at)]
  return a.date === b.date ? t('cmp.nameDay', { date: a.date, a: a.time, b: b.time }) : t('cmp.name', { a: a.date, b: b.date })
}

function fmtValue(row, v, sign = '') {
  if (v == null) return '—'
  if (row.fmt === 'text') return v
  if (row.fmt === 'dur') return fmtDur(v)
  const text = Number(v).toLocaleString(document.documentElement.lang || undefined, { maximumFractionDigits: row.digits || 0 })
  return sign + text + (row.unit === '/s' ? '/s' : row.unit ? ' ' + row.unit : '')
}

function Card({ title, right, part, screenOnly = false, children }) {
  return (
    <section className={'sqa-card mb-3' + (screenOnly ? ' d-print-none' : '')} data-part={part}>
      <div className="sqa-card-header">
        <h2 className="h6 sqa-muted text-uppercase small mb-0">{title}</h2>
        {right}
      </div>
      <div className="sqa-card-body">{children}</div>
    </section>
  )
}

function Metrics({ rows, runs }) {
  const { t } = useLang()
  return (
    <Card title={t('cmp.metrics')}>
      <div className="table-responsive">
        <table className="sqa-table sqa-table--flush">
          <thead>
            <tr>
              <th>{t('cmp.value')}</th>
              {runs.map((r, i) => (
                <th key={r.run_uuid} className="text-end">
                  {LETTERS[i]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.labelKey}>
                <td>{t(row.labelKey)}</td>
                {row.cells.map((c, i) => (
                  <td key={runs[i].run_uuid} className="text-end text-nowrap">
                    {fmtValue(row, c.value)}
                    {c.tone !== 0 && (
                      <span className={'ms-1 small fw-semibold ' + (c.tone > 0 ? 'text-success' : 'text-danger')}>
                        <span aria-hidden="true">{c.delta > 0 ? '▲' : '▼'}</span> {fmtValue(row, Math.abs(c.delta))}
                        <span className="visually-hidden"> {t(c.tone > 0 ? 'cmp.isBetter' : 'cmp.isWorse')}</span>
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function FindingList({ label, items, tone }) {
  const { t } = useLang()
  const [all, setAll] = useState(false)
  return (
    <div className="col-md-4">
      <div className="fw-semibold mb-1">
        {label} <span className={'badge ' + tone}>{items.length}</span>
      </div>
      <ul className="list-unstyled small mb-0">
        {items.map((f, i) => (
          <li key={f.title} className={'mb-1' + (all || i < 12 ? '' : ' d-none d-print-block')} style={{ overflowWrap: 'anywhere' }}>
            {f.title}{' '}
            <span className="sqa-muted">
              · {SEVERITY_ORDER.includes(f.severity) ? t('sev.' + f.severity) : f.severity}
              {f.before > 0 && f.before !== f.pages
                ? ' · ' + t('cmp.pagesWere', { n: f.pages, old: f.before })
                : f.pages > 1 && ' · ' + t('cmp.pages', { n: f.pages })}
            </span>
          </li>
        ))}
        {!items.length && <li className="sqa-muted">{t('cmp.none')}</li>}
      </ul>
      {!all && items.length > 12 && (
        <button type="button" className="btn btn-link btn-sm p-0" onClick={() => setAll(true)}>
          {t('cmp.showAll', { n: items.length })}
        </button>
      )}
    </div>
  )
}

export default function CompareView({ section, source, includeHidden, readOnly, aiReady, backLabel, onOpenAiSettings, onSaved, onBack }) {
  const { t } = useLang()
  const [resumed, setResumed] = useState(false) // the running AI evaluation was asked for before this view opened
  const asking = useRef(false)
  const [runs, setRuns] = useState(null) // baseline first; null = loading
  const [missing, setMissing] = useState(0)
  const [saved, setSaved] = useState(null) // {uuid, name, runs: [uuid], evals} as stored
  const [name, setName] = useState('')
  const [pair, setPair] = useState(null) // findings of the baseline and of the newest other run
  const [diffFailed, setDiffFailed] = useState(false)
  const [evalId, setEvalId] = useState(null)
  const [busy, setBusy] = useState('') // '' | save | ai
  const [error, setError] = useState('')
  const [failed, setFailed] = useState('')
  const alive = useRef(true)
  const savedId = useRef('')

  const adopt = useCallback((data) => {
    const c = data.compare
    const found = c.run_uuids.map((u) => data.runs[u]).filter(Boolean)
    savedId.current = c.uuid
    setSaved({ uuid: c.uuid, name: c.name, runs: c.run_uuids, evals: c.evals })
    setEvalId(c.evals.length ? c.evals[0].id : null)
    setMissing(c.run_uuids.length - found.length)
    // Without its baseline the comparison would judge against another run: only the stored texts are left.
    setRuns(data.runs[c.run_uuids[0]] ? found : [])
    return c
  }, [])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    if (source.uuid && source.uuid === savedId.current) return undefined // just stored here, only the address changed
    let current = true
    window.scrollTo(0, 0)
    savedId.current = ''
    setRuns(null)
    setSaved(null)
    setMissing(0)
    setError('')
    setFailed('')
    const load = source.uuid
      ? api.compareSaved(source.uuid).then((data) => {
          if (current) setName(adopt(data).name)
        })
      : api.compare(source.runs).then((data) => {
          if (!current) return
          const found = orderRuns((data.runs || []).filter((r) => r && r.run_uuid))
          setRuns(found)
          setMissing(source.runs.length - found.length)
          if (found.length > 1) setName(defaultName(t, found))
        })
    load.catch((e) => {
      if (current) setFailed(e && e.message === 'not_found' ? 'cmp.gone' : 'cmp.loadFailed')
    })
    return () => {
      current = false
    }
  }, [source]) // eslint-disable-line react-hooks/exhaustive-deps -- one load per opened comparison

  const enough = Boolean(runs && runs.length > 1)
  const base = enough ? runs[0] : null
  const last = enough ? newestOther(runs) : null
  const baseId = base ? base.run_uuid : ''
  const lastId = last ? last.run_uuid : ''
  const partial = Boolean(base && (isPartial(base) || isPartial(last))) // a missing finding may be on a page not checked
  const judged = Boolean(base && !partial)
  const hasFindings = Boolean(judged && FINDING_SUITES.has(base.suite) && FINDING_SUITES.has(last.suite))
  useEffect(() => {
    setPair(null)
    setDiffFailed(false)
    if (!judged) return undefined
    let current = true
    Promise.all([api.findings(baseId, includeHidden), api.findings(lastId, includeHidden)])
      .then(([a, b]) => {
        if (current) Array.isArray(a) && Array.isArray(b) ? setPair([a, b]) : setDiffFailed(true)
      })
      .catch(() => {
        if (current) setDiffFailed(true)
      })
    return () => {
      current = false
    }
  }, [baseId, lastId, judged, includeHidden])
  const diff = useMemo(() => (pair && hasFindings ? diffCauses(section, pair[0], pair[1], t) : null), [pair, hasFindings, section, t])

  const rows = useMemo(() => (enough ? metricRows(section, runs) : []), [enough, section, runs])
  const score = useMemo(() => (enough ? compareScore(section, runs) : null), [enough, section, runs])
  const shots = useMemo(() => (runs || []).filter((r) => VISUAL_SUITES.has(r.suite)).map((r) => r.run_uuid), [runs])
  const labels = useMemo(() => Object.fromEntries((runs || []).map((r, i) => [r.run_uuid, LETTERS[i]])), [runs])
  const evals = saved ? saved.evals : []
  const shownEval = evals.find((e) => e.id === evalId) || evals[0]
  // With a missing run the stored order stays as it is; only the name can change.
  const runIds = missing && saved ? saved.runs : uuidsOf(runs || [])
  const dirty = !saved || saved.name !== name.trim() || saved.runs.join() !== runIds.join()

  // Stores the comparison and returns its uuid. The same runs are stored once: then the stored one opens.
  const store = async () => {
    const send = async (uuid) => {
      const r = await api.compareSave({ uuid, section, name: name.trim(), runs: runIds })
      if (r.status !== 'ok') throw new Error(r.reason)
      return r.uuid
    }
    const uuid = await send(saved ? saved.uuid : '')
    if (!saved && name.trim() !== defaultName(t, runs)) await send(uuid) // an own name also wins over the stored one
    return uuid
  }
  const reload = async (uuid) => {
    const data = await api.compareSaved(uuid)
    if (!alive.current) return
    setName(adopt(data).name)
    onSaved(uuid)
  }
  const errText = (code) => optionalText(t, 'cmp.err.' + code, t('cmp.err.other'))

  const save = async () => {
    setBusy('save')
    setError('')
    try {
      await reload(await store())
    } catch (e) {
      if (alive.current) setError(errText(e && e.message))
    }
    if (alive.current) setBusy('')
  }
  // ask(uuid) of the plugin resolves when the new evaluation is stored or rejects with an AI error code.
  const evaluate = async (ask) => {
    asking.current = true
    setResumed(false)
    setBusy('ai')
    setError('')
    let uuid = saved && !dirty ? saved.uuid : ''
    try {
      if (!uuid) {
        uuid = await store()
        await reload(uuid)
      }
    } catch (e) {
      asking.current = false
      if (alive.current) {
        setError(errText(e && e.message))
        setBusy('')
      }
      return
    }
    try {
      await ask(uuid)
      await reload(uuid)
    } catch (e) {
      if (alive.current) setError(aiErrText(t, e && e.message))
    }
    asking.current = false
    if (alive.current) setBusy('')
  }
  const aiJob = saved ? 'compare:' + saved.uuid : ''
  useEffect(() => {
    if (!aiJob || readOnly || asking.current) return undefined
    let live = true
    aiRunning(aiJob).then((yes) => {
      if (live && yes && !asking.current) {
        setResumed(true)
        setBusy('ai')
      }
    })
    return () => {
      live = false
    }
  }, [aiJob, readOnly])
  const aiEnded = async (reason) => {
    await reload(saved.uuid).catch(() => {})
    if (!alive.current) return
    if (reason) setError(aiErrText(t, reason))
    setBusy('')
  }
  const changeBase = (uuid) => {
    const next = orderRuns(runs, uuid)
    if (evals.length) {
      setSaved(null) // the evaluation belongs to the old baseline: this becomes a new comparison
      setName(defaultName(t, next))
    } else if (!saved && name === defaultName(t, runs)) setName(defaultName(t, next))
    setRuns(next)
  }

  const evalPicker = evals.length > 1 && (
    <select
      className="form-select form-select-sm"
      style={{ width: 'auto' }}
      aria-label={t('cmp.aiVersion')}
      value={shownEval.id}
      onChange={(e) => {
        setEvalId(Number(e.target.value))
      }}
    >
      {evals.map((e) => (
        <option key={e.id} value={e.id}>
          {fmtDateTime(e.created_at)}
        </option>
      ))}
    </select>
  )
  const canAsk = registry.slots['compare-ai'].length > 0 && !readOnly && enough && !missing

  return (
    <div className="sqa-compare" aria-busy={judged && !pair && !diffFailed}>
      <div className="d-flex flex-wrap gap-2 mb-3">
        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={onBack}>
          <i className="bi bi-arrow-left" aria-hidden="true"></i> {backLabel}
        </button>
        {enough && <PluginSlot name="compare-bar" section={section} title={name.trim()} runs={runs} loading={judged && !pair && !diffFailed} />}
      </div>
      <div className="sqa-card mb-3">
        <div className="sqa-card-header sqa-compare-head">
          <input
            className="form-control"
            value={name}
            maxLength={120}
            disabled={!runs || readOnly || Boolean(busy)}
            aria-label={t('cmp.nameLabel')}
            onChange={(e) => setName(e.target.value)}
          />
          {runs &&
            !readOnly &&
            (enough || saved) &&
            (dirty ? (
              <button type="button" className="btn btn-primary" disabled={Boolean(busy) || !name.trim()} onClick={save}>
                {t('cmp.save')}
              </button>
            ) : (
              <span className="badge text-bg-success">
                <i className="bi bi-check2" aria-hidden="true"></i> {t('cmp.saved')}
              </span>
            ))}
        </div>
        <div className="sqa-card-body">
          {error && (
            <div className="alert alert-warning" role="alert">
              {error}
            </div>
          )}
          {failed && (
            <div className="alert alert-warning mb-0" role="alert">
              {t(failed)}
            </div>
          )}
          {!runs && !failed && (
            <p className="sqa-muted mb-0" aria-busy="true">
              {t('runs.loading')}
            </p>
          )}
          {missing > 0 && (
            <div className="alert alert-warning" role="alert">
              {t(enough ? 'cmp.missing' : 'cmp.tooFew')}
            </div>
          )}
          {enough && (
            <>
              <ul className="list-unstyled small mb-2">
                {runs.map((r, i) => (
                  <li key={r.run_uuid} className="mb-1" style={{ overflowWrap: 'anywhere' }}>
                    <span className={'badge ' + (i ? 'text-bg-secondary' : 'sqa-badge-base')}>{LETTERS[i]}</span> {fmtDateTime(r.created_at)} ·{' '}
                    {testLabel(r, t)} · {runAddress(r)}
                    {isPartial(r) && <strong> · {[t('st.cancelled'), stoppedText(r, t)].filter(Boolean).join(', ')}</strong>}
                    {i === 0 && <strong> · {t('cmp.baseline')}</strong>}
                  </li>
                ))}
              </ul>
              {!readOnly && !missing && (
                <label className="small d-flex flex-wrap align-items-center gap-2 mb-3 d-print-none">
                  {t('cmp.baseline')}
                  <select
                    className="form-select form-select-sm"
                    style={{ width: 'auto', maxWidth: '100%' }}
                    value={baseId}
                    disabled={Boolean(busy)}
                    onChange={(e) => changeBase(e.target.value)}
                  >
                    {orderRuns(runs).map((r) => (
                      <option key={r.run_uuid} value={r.run_uuid}>
                        {fmtDateTime(r.created_at)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {paramsDiffer(section, runs) && (
                <div className="alert alert-warning" role="alert">
                  <i className="bi bi-exclamation-triangle" aria-hidden="true"></i> {t('cmp.params')}
                </div>
              )}
              <div className="sqa-compare-result">
                <span className={'badge fs-6 ' + (VERDICT_BADGE[score.verdict] || 'text-bg-secondary')}>
                  {t('cmp.v.' + (score.verdict || (partial ? 'stopped' : 'none')))}
                </span>
                <div className="small">
                  {score.verdict && <div>{t('cmp.sumMetrics', { b: score.better, w: score.worse, e: score.equal })}</div>}
                  {diff && <div>{t('cmp.sumFindings', { f: diff.fixed.length, n: diff.added.length, r: diff.recurring.length })}</div>}
                  {runs.length > 2 && <div className="sqa-muted">{t('cmp.pair', { a: 'A', b: labels[lastId] })}</div>}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      {pair && <CompareOverview section={section} runs={[base, last]} findings={pair} letters={['A', labels[lastId]]} diff={diff} />}
      {(evals.length > 0 || canAsk) && (
        <Card
          title={
            <>
              <i className="bi bi-stars" aria-hidden="true"></i> {t('ai.evalTitle')}
            </>
          }
          right={evalPicker}
          part="ai"
          screenOnly={!shownEval}
        >
          {shownEval && <AiEvalEntry entry={shownEval} suite={section} readOnly={readOnly} />}
          {busy === 'ai' && <AiProgress job={aiJob} onEnd={resumed ? aiEnded : undefined} />}
          {canAsk && busy !== 'ai' && (
            <div className="d-print-none">
              <PluginSlot
                name="compare-ai"
                again={Boolean(shownEval)}
                ready={aiReady}
                disabled={Boolean(busy) || !name.trim()}
                evaluate={evaluate}
                onSetup={onOpenAiSettings}
              />
            </div>
          )}
        </Card>
      )}
      {rows.length > 0 && <Metrics rows={rows} runs={runs} />}
      {diffFailed && hasFindings && (
        <div className="alert alert-warning" role="alert">
          {t('cmp.findingsFailed')}
        </div>
      )}
      {diff && diff.added.length + diff.fixed.length + diff.recurring.length > 0 && (
        <Card title={t('cmp.findings')} part="findings" right={<span className="small sqa-muted">{t('cmp.pair', { a: 'A', b: labels[lastId] })}</span>}>
          <div className="row g-3">
            <FindingList label={t('cmp.new')} items={diff.added} tone="text-bg-danger" />
            <FindingList label={t('cmp.fixed')} items={diff.fixed} tone="text-bg-success" />
            <FindingList label={t('cmp.open')} items={diff.recurring} tone="text-bg-secondary" />
          </div>
        </Card>
      )}
      {enough && shots.length > 1 && shots[0] === baseId && (
        <ScreenshotCompare runUuids={shots} labels={labels} preferred={lastId} includeHidden={includeHidden} readOnly={readOnly} />
      )}
    </div>
  )
}
