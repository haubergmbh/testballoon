import { Fragment, useId, useMemo, useState } from 'react'
import AreaMark from './AreaMark.jsx'
import { ActionMenu, IconButton, SortTh, sortItems, StatusMark, TableCard, TablePager, TableSearch, useTableView } from './tablekit.jsx'
import { fmtCell, fmtDateTime, fmtDur as _fmtDur, localeFor, parseTs, tzLabel } from '../time.js'
import { useLang } from '../i18n.js'
import { originLabel } from '../labels.js'
import { runAddress } from '../site.js'
import { areaOf } from '../areas.js'
import { hasRuns, pathFor } from '../routes.js'
import { outcomeText } from '../checks.js'
import { lightOf } from '../runlight.js'
import { taskRun, testLabel } from '../runtests.js'
import { MAX_COMPARE } from '../viewspec/capabilities.js'
import { previousRun } from '../viewspec/compare.js'
import { zoneName } from '../zones.js'
import { canAgain } from '../again.js'
import { chargedText } from '../loadtest.js'
import { PluginSlot } from './PluginView.jsx'
import { Light } from './ResultBlocks.jsx'
import RunLog from './RunLog.jsx'

const MAX_DELETE = 200 // per request, rundelete.MAX_RUNS

// Re-exported so the other views share one format of times and durations.
export function fmtTime(s) {
  return fmtDateTime(s)
}
export const fmtDur = _fmtDur

// Where a test stands. Unknown states keep their own name.
const KNOWN = ['done', 'passed', 'failed', 'error', 'timed_out', 'queued', 'dispatched', 'running', 'cancelled']
export function RunStatus({ status }) {
  const { t } = useLang()
  const s = String(status || '').toLowerCase()
  return <StatusMark status={s} label={KNOWN.includes(s) ? t('st.' + s) : status || t('st.unknown')} />
}

// What came out: the light of its result page, or the status of a run without a verdict.
export function RunVerdict({ run }) {
  const light = lightOf(run)
  return light ? <Light state={light} /> : <RunStatus status={run.status} />
}
export const verdictText = (run, t) => t(lightOf(run) ? 'light.' + lightOf(run) : 'st.' + run.status)

// Date and time of a run, short enough for one table cell.
export function RunTime({ value }) {
  const { t } = useLang()
  const time = fmtCell(value)
  return (
    <span className="sqa-run-time">
      {time.date} <span className="sqa-muted">{time.time}</span>
      {time.unknownZone && (
        <span className="sqa-muted" title={t('runs.tzUnknownTitle')}>
          {' '}
          {t('runs.tzUnknown')}
        </span>
      )}
    </span>
  )
}

// What came out, in one line.
const outcome = (run, t, lang) =>
  outcomeText(run, t, (v, digits) => Number(v).toLocaleString(localeFor(lang), { minimumFractionDigits: digits, maximumFractionDigits: digits }))

// Stops a test that waits or runs, the same button for every kind of test. stopping: it was pressed, the test ends soon.
// free: no load yet, so stopping costs nothing.
export function StopRun({ onStop, stopping = false, strong = false, free = false }) {
  const { t } = useLang()
  return (
    <button
      type="button"
      className={'btn btn-sm flex-shrink-0 sqa-stop ' + (free ? 'btn-outline-secondary' : strong ? 'btn-danger' : 'btn-outline-danger')}
      disabled={stopping}
      onClick={onStop}
      title={t('q.stopTitle')}
    >
      <i className={'bi ' + (free ? 'bi-x-lg' : 'bi-stop-fill')} aria-hidden="true"></i> {t(stopping ? 'q.stopping' : free ? 'live.stopFree' : 'q.stop')}
    </button>
  )
}

// What a waiting test waits for, as far as our engine says it.
export function waitText(t, zones) {
  return zones && zones.length ? t('q.waitsFor', { zones: zones.map((z) => zoneName(t, z)).join(', ') }) : ''
}

// Why a test waits: for a server of our engine, or behind the tests of this dashboard. section: the one on screen, a link to it says nothing new.
export function WaitReason({ task, section = '' }) {
  const { t } = useLang()
  if (task.offer) return <strong>{t('q.asks')}</strong>
  if (!task.line) return waitText(t, task.waiting_for)
  const behind = task.line.behind ? areaOf(task.line.behind) : ''
  return (
    <>
      {t('q.behind', { n: task.line.place })}
      {behind && behind !== section && hasRuns(behind) && (
        <>
          {' '}
          <a href={pathFor(behind)} onClick={(e) => e.stopPropagation()}>
            {t('q.showRunning')}
          </a>
        </>
      )}
    </>
  )
}

// waiting: tests without a result yet, always on top of the first page. A run with taskOnly failed or was stopped before it delivered a result, it opens its log.
// pick: { selected: [run_uuid], onToggle(run), onPair([older, newer]) } turns the list into the choice for a comparison.
// onAgain(run) opens the start dialog with the values of a run, only where canAgain(run).
// onDelete([run_uuid], done): asks before it deletes, done() follows the deletion; a row with fixed is not stored here and cannot be deleted.
// showAddress: false where every run tests the same website.
// title, hint and menu (items) fill the head of the card; notice stands above the rows.
export default function RunsTable({
  runs,
  waiting = [],
  onCancel,
  cancelling = '',
  pick = null,
  showAddress = true,
  onSelect,
  onExport,
  onHide,
  onRestore,
  onDelete = null,
  onAgain = null,
  loadLimit = 200,
  readOnly = false,
  title,
  hint = '',
  menu = [],
  notice = null,
}) {
  const { t, lang } = useLang()
  const barId = useId()
  // The test is a column only where a section has several or saved ones; elsewhere every row would say the same.
  const several = useMemo(
    () => runs.some((r) => r.test_name) || new Set([...runs.map((r) => testLabel(r, t)), ...waiting.map((w) => testLabel(taskRun(w), t))]).size > 1,
    [runs, waiting, t],
  )
  const priced = useMemo(() => runs.some((r) => r.minutes != null), [runs])
  const columns = useMemo(
    () =>
      [
        { key: 'status', label: t('sort.status'), sortVal: (r) => lightOf(r) || r.status, searchVals: (r) => verdictText(r, t) },
        {
          key: 'time',
          label: t('sort.time'),
          sortVal: (r) => {
            const { date } = parseTs(r.created_at)
            return date && date.getTime()
          },
          searchVals: (r) => [fmtDateTime(r.created_at), fmtCell(r.created_at).date],
        },
        several && {
          key: 'suite',
          label: t('sort.suite'),
          sortVal: (r) => testLabel(r, t),
          searchVals: (r) => `${r.suite} ${testLabel(r, t)} ${r.test_name || ''}`,
        },
        showAddress && { key: 'target', label: t('runs.address'), sortVal: runAddress, searchVals: runAddress },
        { key: 'kpis', label: t('runs.result'), searchVals: (r) => outcome(r, t, lang) },
        priced && { key: 'minutes', label: t('runs.price'), sortVal: (r) => r.minutes ?? -1, searchVals: (r) => chargedText(t, r.minutes) },
        { key: 'origin', label: t('runs.origin'), wide: true, sortVal: (r) => r.origin || 'manual', searchVals: (r) => originLabel(t, r.origin) },
        { key: 'duration', label: t('sort.duration'), wide: true, sortVal: (r) => r.duration_ms },
      ].filter(Boolean),
    [t, lang, several, showAddress, priced],
  )

  // Set by a plugin in the runs-bar slot: { only: Set of run_uuid | null, groups: Map run_uuid → heading | null, rest }.
  const [barView, setBarView] = useState(null)
  const only = barView && barView.only
  const groups = barView && barView.groups
  const rows = useMemo(() => (only ? runs.filter((r) => only.has(r.run_uuid)) : runs), [runs, only])
  const groupOf = useMemo(() => (groups ? (r) => groups.get(r.run_uuid) || '' : null), [groups])
  const tv = useTableView(rows, columns, { storeKey: 'runs', initialSort: { key: 'time', dir: 'desc' }, groupOf })
  // The live log below the row of a test without a result yet: open while it runs, unless it was closed. Load tests have their live view instead.
  const [logs, setLogs] = useState({}) // run_uuid → opened or closed by hand
  const isLogOpen = (task) => task.kind !== 'performance' && !pick && Boolean(task.task_uuid) && (logs[task.task_uuid] ?? task.status === 'running')
  const logButton = (task) => {
    const open = isLogOpen(task)
    return (
      task.kind !== 'performance' &&
      !pick &&
      task.task_uuid && (
        <IconButton
          icon="bi-list-ul"
          className={open ? 'active' : ''}
          aria-expanded={open}
          onClick={() => setLogs((was) => ({ ...was, [task.task_uuid]: !open }))}
          label={t(open ? 'step.hide' : 'step.show') + ' — ' + fmtDateTime(task.created)}
        />
      )
    )
  }
  const logRow = (task) =>
    isLogOpen(task) && (
      <tr className="sqa-log-row">
        <td colSpan={width}>
          <RunLog key={task.task_uuid} run={task.task_uuid} />
        </td>
      </tr>
    )
  // Several runs to delete: null = no choice, else the chosen run_uuids.
  const [marked, setMarked] = useState(null)
  const marking = Boolean(onDelete && !pick && marked)
  const deletable = (r) => Boolean(onDelete && r.run_uuid && !r.fixed)
  const chosen = marking ? rows.filter((r) => deletable(r) && marked.includes(r.run_uuid)).map((r) => r.run_uuid) : []
  const mark = (uuid) => setMarked(chosen.includes(uuid) ? chosen.filter((u) => u !== uuid) : [...chosen, uuid].slice(0, MAX_DELETE))
  const all = marking
    ? tv.rows
        .filter(deletable)
        .map((r) => r.run_uuid)
        .slice(0, MAX_DELETE)
    : []
  const allChosen = all.length > 0 && all.every((u) => chosen.includes(u))
  const full = pick && pick.selected.length >= MAX_COMPARE
  const rest = (showAddress ? 4 : 3) + (priced ? 1 : 0) // columns after status, time and test
  const width = columns.length + (pick || marking ? 2 : 1)
  const again = (r) => onAgain && canAgain(r) && { icon: 'bi-arrow-repeat', label: t('again.start'), onClick: () => onAgain(r) }
  const deleteItem = (r) => ({ icon: 'bi-trash3', label: t('del.one'), danger: true, onClick: () => onDelete([r.run_uuid]) })
  const note = [t('runs.zone', { tz: tzLabel() }), runs.length >= loadLimit && t('runs.newest', { n: loadLimit })].filter(Boolean).join(' · ')

  return (
    <TableCard
      title={title}
      hint={hint}
      count={tv.total + waiting.length}
      search={<TableSearch value={tv.query} onChange={tv.setQuery} placeholder={t('runs.filter')} />}
      menu={
        <ActionMenu
          label={t('runs.more')}
          items={[
            ...menu,
            onDelete && !pick && { icon: 'bi-trash3', label: t('del.several'), pressed: marking, onClick: () => setMarked(marking ? null : []) },
            ...sortItems(
              columns.filter((c) => ['time', 'status'].includes(c.key)),
              tv.sort,
              tv.toggleSort,
              t,
            ),
          ]}
        />
      }
    >
      {notice}
      <div className="sqa-table-bar">
        <PluginSlot name="runs-bar" runs={runs} onView={setBarView} readOnly={readOnly} />
      </div>
      {marking && (
        <div className="d-flex flex-wrap align-items-center gap-2 px-3 pb-3" data-part="delete-bar">
          <div className="form-check mb-0 me-auto">
            <input
              id={barId}
              type="checkbox"
              className="form-check-input"
              checked={allChosen}
              disabled={!all.length}
              onChange={() => setMarked(allChosen ? [] : all)}
            />
            <label className="form-check-label" htmlFor={barId}>
              {t('del.all', { n: all.length })}
            </label>
          </div>
          <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setMarked(null)}>
            {t('trig.cancel')}
          </button>
          <button type="button" className="btn btn-sm btn-danger" disabled={!chosen.length} onClick={() => onDelete(chosen, () => setMarked(null))}>
            {t('del.chosen', { n: chosen.length })}
          </button>
        </div>
      )}
      <table className="sqa-table sqa-stack sqa-run-list">
        <thead>
          <tr>
            {(pick || marking) && <td></td>}
            {columns.map((c) =>
              c.sortVal ? (
                <SortTh key={c.key} label={c.label} colKey={c.key} sort={tv.sort} onSort={tv.toggleSort} />
              ) : (
                <th key={c.key} scope="col">
                  {c.label}
                </th>
              ),
            )}
            <td></td>
          </tr>
        </thead>
        <tbody>
          {tv.page === 0 &&
            waiting.map((task) => (
              <Fragment key={task.task_uuid}>
                <tr className="sqa-run-row" data-part="waiting">
                  {(pick || marking) && <td></td>}
                  <td>
                    <RunStatus status={task.status} />
                  </td>
                  <td>
                    <RunTime value={task.created} />
                  </td>
                  {several && <td>{testLabel(taskRun(task), t)}</td>}
                  <td className={task.offer ? 'small' : 'sqa-wide sqa-muted small'} colSpan={rest}>
                    <WaitReason task={task} section={areaOf(task.kind)} />
                  </td>
                  <td className="sqa-row-actions">
                    {onCancel && <StopRun onStop={() => onCancel(task.task_uuid)} stopping={task.cancelling || cancelling === task.task_uuid} />}
                    {logButton(task)}
                  </td>
                </tr>
                {logRow(task)}
              </Fragment>
            ))}
          {tv.view.map((r, i) => {
            const group = groupOf ? groupOf(r) : ''
            const heading = groupOf && (i === 0 || group !== groupOf(tv.view[i - 1])) ? group || barView.rest : ''
            const kpi = outcome(r, t, lang)
            const flaky = r.kpis && r.kpis.flaky > 0 ? r.kpis.flaky : 0
            const previous = pick && r.run_uuid ? previousRun(r, runs) : null
            const picked = marking ? chosen.includes(r.run_uuid) : Boolean(pick && pick.selected.includes(r.run_uuid))
            const when = fmtDateTime(r.created_at)
            const address = runAddress(r)
              .replace(/^https?:\/\//, '')
              .replace(/\/$/, '')
            const open = !pick && !marking && onSelect && !(r.taskOnly && r.fixed) ? () => onSelect(r) : null
            const toggle = marking ? deletable(r) && (() => mark(r.run_uuid)) : pick && (picked || !full) ? () => pick.onToggle(r) : null
            return (
              <Fragment key={r.id}>
                {heading && (
                  <tr className="sqa-table-group">
                    <th scope="colgroup" colSpan={width}>
                      {heading}
                    </th>
                  </tr>
                )}
                {/* The whole row reacts to the mouse; the keyboard has the box or the magnifier. */}
                <tr
                  className={'sqa-run-row' + (picked ? ' active' : '') + (r.hidden ? ' sqa-row-hidden' : '') + (open || toggle ? ' sqa-row-click' : '')}
                  onClick={open || toggle || undefined}
                >
                  {pick && (
                    <td className="sqa-row-check" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="form-check-input"
                        checked={picked}
                        disabled={!picked && full}
                        onChange={() => pick.onToggle(r)}
                        aria-label={t('runs.compareSel') + ' — ' + when}
                      />
                    </td>
                  )}
                  {marking && (
                    <td className="sqa-row-check" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="form-check-input"
                        checked={picked}
                        disabled={!deletable(r)}
                        onChange={() => mark(r.run_uuid)}
                        aria-label={t('del.mark') + ' — ' + when}
                      />
                    </td>
                  )}
                  <td>
                    <RunVerdict run={r} />
                    {flaky > 0 && (
                      <span className="badge text-bg-warning ms-2" title={t('runs.flakyTitle')}>
                        {t('runs.flaky', { n: flaky })}
                      </span>
                    )}
                    {r.hidden && <span className="small sqa-muted ms-2">{t('runs.hidden')}</span>}
                  </td>
                  <td className="sqa-cell-line">
                    <RunTime value={r.created_at} />
                    {showAddress && !r.taskOnly && address && <span className="sqa-phone"> · {address}</span>}
                  </td>
                  {several && (
                    <td>
                      {r.test_name ? (
                        <span className="text-break" title={testLabel(r, t)}>
                          {r.test_name}
                        </span>
                      ) : (
                        testLabel(r, t) || '—'
                      )}
                    </td>
                  )}
                  {r.taskOnly ? (
                    <td colSpan={rest}>{[r.reason, chargedText(t, r.minutes)].filter(Boolean).join(' · ')}</td>
                  ) : (
                    <>
                      {showAddress && (
                        <td className="sqa-cell-address">
                          <span className="sqa-wide">{address || '—'}</span>
                          <div>
                            <PluginSlot name="run-row" run={r} />
                          </div>
                        </td>
                      )}
                      <td className={kpi || r.ignored > 0 ? undefined : 'sqa-wide'}>
                        {kpi || '—'}
                        {r.ignored > 0 && <span className="small sqa-muted d-block">{t(r.ignored === 1 ? 'ign.count1' : 'ign.count', { n: r.ignored })}</span>}
                        {!showAddress && (
                          <div>
                            <PluginSlot name="run-row" run={r} />
                          </div>
                        )}
                      </td>
                      {priced && <td className={r.minutes == null ? 'sqa-wide sqa-muted' : 'text-nowrap'}>{chargedText(t, r.minutes) || '—'}</td>}
                      <td className="sqa-wide sqa-muted sqa-cell-words">{originLabel(t, r.origin)}</td>
                      <td className="sqa-wide sqa-muted text-nowrap">{_fmtDur(r.duration_ms)}</td>
                    </>
                  )}
                  <td className="sqa-row-actions" onClick={(e) => e.stopPropagation()}>
                    {previous && (
                      <IconButton
                        icon="bi-layout-split"
                        label={t('cmp.previous') + ' — ' + when}
                        onClick={() => pick.onPair([previous.run_uuid, r.run_uuid])}
                      />
                    )}
                    {r.taskOnly && open && <IconButton icon="bi-search" onClick={open} label={t('runs.detailsOpen') + ' — ' + when} />}
                    {r.taskOnly && !pick && (deletable(r) || again(r)) && (
                      <ActionMenu label={t('table.more') + ' — ' + when} items={[again(r), deletable(r) && deleteItem(r)]} />
                    )}
                    {!pick && !r.taskOnly && (
                      <>
                        <IconButton icon="bi-search" onClick={() => onSelect(r)} label={t('runs.detailsOpen') + ' — ' + when} />
                        <ActionMenu
                          label={t('table.more') + ' — ' + when}
                          items={[
                            again(r),
                            { icon: 'bi-download', label: t('runs.exportCsv'), onClick: () => onExport(r) },
                            r.hidden
                              ? onRestore && { icon: 'bi-eye', label: t('runs.restore'), onClick: () => onRestore(r) }
                              : onHide && { icon: 'bi-eye-slash', label: t('runs.hide'), onClick: () => onHide(r) },
                            deletable(r) && deleteItem(r),
                          ]}
                        >
                          {!readOnly && r.run_uuid && !r.hidden && <PluginSlot name="run-actions" run={r} />}
                        </ActionMenu>
                      </>
                    )}
                  </td>
                </tr>
              </Fragment>
            )
          })}
          {tv.total === 0 && !waiting.length && (
            <tr className="sqa-table-empty">
              <td colSpan={width}>{t('runs.empty')}</td>
            </tr>
          )}
        </tbody>
      </table>
      <TablePager page={tv.page} pageCount={tv.pageCount} total={tv.total} pageSize={tv.pageSize} onPage={tv.setPage} onPageSize={tv.setPageSize} note={note} />
    </TableCard>
  )
}
