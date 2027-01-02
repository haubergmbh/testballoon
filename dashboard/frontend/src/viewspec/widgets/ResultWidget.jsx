import { RunTime } from '../../components/RunsTable.jsx'
import { usePrinting } from '../../components/tablekit.jsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api.js'
import { useLang } from '../../i18n.js'
import { fmtDateTime, fmtDur, fmtShort, localeFor } from '../../time.js'
import { comparableRuns } from '../../comparable.js'
import { severitySegments } from '../bind.js'
import Chart from './primitives/Chart.jsx'
import { RESULT_SECTIONS } from '../../resultsections.js'
import { runAddress } from '../../site.js'
import { areaOf } from '../../areas.js'
import AiEvaluate from '../../components/AiEvaluate.jsx'
import { PluginSlot } from '../../components/PluginView.jsx'
import CheckList from '../../components/CheckList.jsx'
import UnopenedLinks from '../../components/UnopenedLinks.jsx'
import { checksOf, testedText } from '../../checks.js'
import { testLabel } from '../../runtests.js'
import { Block, FindingItem, Light, PartCards, Scale, Verdict } from '../../components/ResultBlocks.jsx'

const TOP = 3
const MORE = 5
const TABLE_RUNS = 5
const TREND_RUNS = 10

// The address belongs to the router, so the link only scrolls.
function toHidden(e) {
  e.preventDefault()
  document.getElementById('hidden-findings')?.scrollIntoView()
}

// Result page of a section: is it good, what to do first, then the details. Shows the open run, else the
// latest one. The section supplies the model and its texts (resultsections.js).
export default function ResultWidget({ opts, ctx }) {
  const { t, lang } = useLang()
  const spec = RESULT_SECTIONS[opts.section]
  const run = ctx.selected || (ctx.runs && ctx.runs[0])
  const history = run ? comparableRuns(ctx.runs, run, TREND_RUNS) : []
  const ids = history
    .map((r) => r.run_uuid)
    .filter(Boolean)
    .join(',')
  const [loaded, setLoaded] = useState({ ids: '', byRun: {} })
  const [allFor, setAllFor] = useState('')
  const printing = usePrinting()

  // The findings of every shown run: the state depends on them, not only on the stored values.
  useEffect(() => {
    if (!ids) return undefined
    let alive = true
    Promise.all(
      ids.split(',').map((id) =>
        api
          .findings(id, ctx.includeHidden)
          .then((f) => [id, Array.isArray(f) ? f : null])
          .catch(() => [id, null]),
      ),
    ).then((rows) => {
      if (alive) setLoaded({ ids, byRun: Object.fromEntries(rows) })
    })
    return () => {
      alive = false
    }
  }, [ids, ctx.includeHidden, ctx.findingsRev])

  // The single checks of the shown run. byRun of the findings is needed too: hidden findings no longer mark a check.
  const [stored, setStored] = useState({ run: '', checks: null })
  const uuid = (run && run.run_uuid) || ''
  useEffect(() => {
    if (!uuid) return undefined
    let alive = true
    api
      .checks(uuid)
      .then((r) => {
        if (alive) setStored({ run: uuid, checks: r.checks })
      })
      .catch(() => {
        if (alive) setStored({ run: uuid, checks: null })
      })
    return () => {
      alive = false
    }
  }, [uuid])
  const checks = useMemo(() => (run && stored.run === uuid ? checksOf(run, stored.checks, loaded.byRun[uuid]) : null), [run, uuid, stored, loaded])
  // What a number above opened: the checks or the findings of one state.
  const [open, setOpen] = useState({ run: '', checks: '', items: '' })
  const focus = open.run === uuid ? open : { checks: '', items: '' }
  const opened = useRef(null)
  const show = (what) => setOpen({ run: uuid, checks: '', items: '', ...what })
  useEffect(() => {
    if (open.checks || open.items) opened.current?.scrollIntoView({ block: 'start' })
  }, [open])

  const question = t(spec.question)
  if (!run)
    return ctx.loading ? null : (
      <Block title={question}>
        <p className="mb-0">{t('res.empty')}</p>
      </Block>
    )
  if (loaded.ids !== ids)
    return (
      <Block title={question}>
        <p className="sqa-muted mb-0" aria-busy="true">
          {t('res.loading')}
        </p>
      </Block>
    )

  const tools = {
    t,
    lang,
    number: (v, digits = 0) => Number(v).toLocaleString(localeFor(lang), { minimumFractionDigits: digits, maximumFractionDigits: digits }),
  }
  const view = (r) => spec.view(r, loaded.byRun[r.run_uuid], tools)
  const views = history.map((r) => ({ run: r, view: view(r) }))
  const res = views[0].view
  const before = views[1] && views[1].view
  const oldest = [...views].reverse()
  const trends = (res.trend || res.parts)
    .map((p) => ({
      ...p,
      points: oldest.map(({ run: r, view: v }) => {
        const at = (v.trend || v.parts).find((x) => x.key === p.key)
        return { label: fmtShort(r.created_at), title: fmtDateTime(r.created_at), value: at ? at.raw : null, state: at && at.state }
      }),
    }))
    .filter((p) => p.points.filter((x) => x.value != null).length > 1)
  const changes =
    before && spec.better
      ? res.parts.flatMap((p) => {
          const old = before.parts.find((b) => b.key === p.key)
          const diff = old ? p.raw - old.raw : 0
          if (!diff) return []
          return [t(diff > 0 === spec.higherIsBetter ? spec.better : spec.worse, { part: p.label, n: Math.abs(diff) })]
        })
      : []

  const rowsOf = (item) => loaded.byRun[run.run_uuid].filter((f) => item.hideIds.includes(f.id))
  const list = (items, openFirst) =>
    items.map((item, i) => (
      <FindingItem
        key={item.key}
        state={item.state}
        title={item.title}
        open={openFirst && i === 0}
        printing={printing}
        rows={item.rows.map(([label, value]) => [
          label,
          Array.isArray(value)
            ? value.length > 0 &&
              value.map((v, n) => (
                <code key={n} className="d-block">
                  {v}
                </code>
              ))
            : value,
        ])}
        action={
          (item.hideIds || item.findingId) && (
            <div className="d-flex flex-wrap gap-2 mt-2">
              {!ctx.readOnly && item.findingId && <PluginSlot name="finding-actions" finding={{ id: item.findingId, name: item.title }} suite={run.suite} />}
              {item.hideIds && ctx.onHideFindings && (
                <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => ctx.onHideFindings(item.hideIds)}>
                  <i className="bi bi-eye-slash" aria-hidden="true"></i> {t('res.hide')}
                </button>
              )}
              {item.hideIds && ctx.onIgnoreFindings && (
                <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => ctx.onIgnoreFindings(rowsOf(item), item.title)}>
                  <i className="bi bi-slash-circle" aria-hidden="true"></i> {t('ign.hide')}
                </button>
              )}
            </div>
          )
        }
      />
    ))
  const causes = severitySegments(res.causes, (k) => `${t('sev.' + k)}: ${res.causes[k]}`)
  const top = res.items.filter((i) => i.state !== 'info').slice(0, TOP)
  const more = res.items.filter((i) => !top.includes(i))
  const showAll = printing || allFor === run.run_uuid
  const listed = checks && (checks.length > 1 || run.suite !== 'lighthouse') // one page alone is already described by the values
  const parts = res.parts.map((p) => (p.opens && (p.opens.items || listed) ? { ...p, onOpen: () => show(p.opens) } : p))
  const focused = focus.items ? res.items.filter((i) => i.state === focus.items) : []

  // The verdict stands once: in the tile above (LastRun.jsx), which is part of the same box. Without the tile, in print and in the
  // report about a section, it stands here. A good result needs no reason; a failed one keeps it, and so does what a result does not cover.
  const tile = Boolean(ctx.selected)
  const noTile = tile ? 'd-none d-print-block' : ''
  const tested = testedText(run, checks, t)
  const reasons = [
    res.state !== 'ok' && !(tile && opts.section === 'qa') && res.count,
    run.kpis?.login_only && t('chk.loginOnly'),
    run.kpis?.login_only && opts.section === 'a11y' && t('chk.loginOnlyTodo'),
    ...changes,
    (res.partial || run.status !== 'passed') && res.detail,
    !changes.length && !res.detail && before && spec.same && res.parts.length > 0 && before.parts.length > 0 && t(spec.same),
  ].filter(Boolean)
  const facts = [
    [t('chk.tested'), tested],
    [t('site.label'), runAddress(run).replace(/^https?:\/\/|\/$/g, '')],
    [t('sort.time'), fmtDateTime(run.created_at)],
    [t('sort.duration'), fmtDur(run.duration_ms)],
  ].filter(([, v]) => v)
  const rowOf = (item, key) => item.rows.find(([label]) => label === t(key))?.[1]
  const overview = (aiState) => (
    <>
      <section className="sqa-card sqa-result-top mb-3">
        <div className={noTile}>
          <Verdict state={res.state} title={res.headline} />
        </div>
        <header data-part="tested">
          <h2 className={'h5 mb-0 ' + noTile}>{run.test_name ? `${testLabel(run, t)}: ${run.test_name}` : testLabel(run, t)}</h2>
          <dl>
            {facts.map(([label, v]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          {reasons.length > 0 && (
            <div>
              {reasons.map((r) => (
                <div key={r}>{r}</div>
              ))}
            </div>
          )}
          <p className="small sqa-muted mb-0">
            {res.lab}
            {spec.passedHint && run.status === 'passed' && ['warn', 'down'].includes(res.state) && (
              <>
                <br />
                {t(spec.passedHint)}
              </>
            )}
            {run.ignored > 0 && (
              <>
                <br />
                <a href="#hidden-findings" onClick={toHidden}>
                  {t(run.ignored === 1 ? 'ign.count1' : 'ign.count', { n: run.ignored })}
                </a>
              </>
            )}
          </p>
        </header>
        <div className="sqa-result-foot">
          {aiState}
          <PluginSlot name="run-head" run={run} runs={ctx.runs} readOnly={ctx.readOnly} />
        </div>
      </section>
      {res.parts.length > 0 && (
        <Block part="parts" title={t(res.startOnly ? 'res.partsStart' : 'res.parts')} hint={res.parts.some((p) => p.limit) && t('res.scaleHint')}>
          <PartCards parts={parts} />
        </Block>
      )}
    </>
  )

  return (
    <div className="sqa-result">
      <PluginSlot
        name="result-cover"
        area={areaOf(run.suite)}
        run={run}
        runs={(ctx.runs || []).length}
        single={tile}
        question={question}
        state={res.state}
        headline={res.headline}
        reasons={reasons}
        parts={res.parts}
        partsTitle={res.startOnly ? t('res.partsStart') : ''}
        first={top.map((item) => ({ state: item.state, title: item.title, todo: rowOf(item, 'res.todo'), who: rowOf(item, 'res.who') }))}
        facts={facts}
        note={res.lab}
      />
      <p className={'sqa-muted mb-2 ' + noTile}>{question}</p>
      {run.run_uuid ? (
        <AiEvaluate
          key={run.run_uuid}
          run={run}
          ready={ctx.aiReady}
          readOnly={ctx.readOnly}
          includeHidden={ctx.includeHidden}
          onSetup={ctx.onAiSetup}
          menuNode={ctx.aiNode}
        >
          {overview}
        </AiEvaluate>
      ) : (
        overview(null)
      )}
      {loaded.byRun[run.run_uuid] === null && (
        <div className="alert alert-warning" role="alert">
          {t('res.loadFailed')}
        </div>
      )}
      {res.risk != null && (
        <Block title={t('res.risk')} hint={t('res.riskHint')}>
          <div className="sqa-parts">
            <div>
              <Chart kind="gauge" height={190} value={res.risk} title={t('res.riskOf', { n: res.risk })} />
              <p className="text-center mb-0">
                <Light state={res.state} />
              </p>
            </div>
            <div>
              {causes.length > 0 ? (
                <Chart
                  kind="donut"
                  height={220}
                  segments={causes}
                  centerLabel={causes.reduce((sum, c) => sum + c.value, 0)}
                  title={causes.map((c) => c.name).join(', ')}
                />
              ) : (
                <p className="sqa-muted text-center py-5 mb-0">{t('find.none')}</p>
              )}
            </div>
          </div>
        </Block>
      )}
      {listed && !run.kpis?.roles && (
        <div ref={focus.checks ? opened : null}>
          <CheckList run={run} checks={checks} only={focus.checks} onOnly={(state) => setOpen({ run: uuid, checks: state, items: '' })} />
        </div>
      )}
      <UnopenedLinks run={run} />
      {!checks && stored.run === uuid && !run.kpis?.roles && !['load', 'lighthouse'].includes(run.suite) && (
        <Block title={t('chk.title')}>
          <p className="sqa-muted mb-0">{t('chk.old')}</p>
        </Block>
      )}
      {focused.length > 0 && (
        <div ref={opened}>
          <Block title={parts.find((p) => p.opens && p.opens.items === focus.items)?.label} hint={focused.length}>
            {list(focused)}
            <button type="button" className="btn btn-sm btn-outline-secondary mt-2" onClick={() => show({})}>
              {t('res.showAll', { n: res.items.length })}
            </button>
          </Block>
        </div>
      )}
      {!focused.length && top.length > 0 && (
        <Block title={t('res.first')} hint={t('res.byEffect')}>
          {list(top, true)}
        </Block>
      )}
      {res.metrics && res.metrics.length > 0 && (
        <Block title={t(res.startOnly ? spec.metricsStart : spec.metrics)} hint={t(spec.metricsHint)}>
          {res.metrics.map((m) => (
            <div key={m.key} className="sqa-metric">
              <span>
                {m.label} <span className="sqa-muted">({m.term})</span>
              </span>
              <span className="text-nowrap">
                <Light state={m.state} compact /> <strong>{m.format(m.value)}</strong>
              </span>
              <Scale value={m.value} limit={m.limit} format={m.format} />
            </div>
          ))}
        </Block>
      )}
      {!focused.length && more.length > 0 && (
        <Block title={t('res.more')} hint={more.length}>
          {list(showAll ? more : more.slice(0, MORE))}
          {more.length > MORE && !showAll && (
            <button type="button" className="btn btn-sm btn-outline-secondary mt-2" onClick={() => setAllFor(run.run_uuid)}>
              {t('res.showAll', { n: more.length })}
            </button>
          )}
        </Block>
      )}
      {history.length > 1 && res.parts.length > 0 && (
        <Block part="history" title={t('res.history')} hint={t(spec.historyHint)}>
          {trends.length > 0 && (
            <div className="sqa-parts mb-3">
              {trends.map((p) => (
                <div key={p.key}>
                  <div className="fw-semibold small">{p.label}</div>
                  <Chart
                    kind="trend"
                    height={170}
                    points={p.points}
                    limit={p.limit}
                    max={p.max}
                    ceiling={p.ceiling}
                    format={p.format}
                    title={p.label + ': ' + p.points.map((x) => (x.value == null ? '—' : (p.format || String)(x.value))).join(', ')}
                  />
                </div>
              ))}
            </div>
          )}
          <table className="sqa-table sqa-table--flush sqa-history">
            <thead>
              <tr>
                <th>{t('res.run')}</th>
                {res.parts.map((p) => (
                  <th key={p.key}>{p.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {views.slice(0, TABLE_RUNS).map(({ run: r, view: row }) => {
                return (
                  <tr key={r.run_uuid}>
                    <td>
                      {r === run ? (
                        <RunTime value={r.created_at} />
                      ) : (
                        <button type="button" className="btn btn-link btn-sm p-0 text-start" onClick={() => ctx.onSelect(r)}>
                          <RunTime value={r.created_at} />
                        </button>
                      )}
                    </td>
                    {res.parts.map((p) => {
                      const cell = row.parts.find((x) => x.key === p.key)
                      return (
                        <td key={p.key}>
                          {cell ? (
                            <>
                              {cell.state && <Light state={cell.state} compact />} {cell.value}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </Block>
      )}
    </div>
  )
}
