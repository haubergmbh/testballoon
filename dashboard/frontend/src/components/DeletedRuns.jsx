import { useEffect, useMemo, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { originLabel } from '../labels.js'
import { requestErrText } from '../runerror.js'
import { testLabel } from '../runtests.js'
import { fmtDateTime, fmtDur } from '../time.js'
import AreaMark from './AreaMark.jsx'
import { RunStatus, RunTime } from './RunsTable.jsx'
import { SortTh, TableCard, TablePager, TableSearch, useTableView } from './tablekit.jsx'

const FULL = 500 // most rows the server sends

const time = (value) => new Date(value).getTime() || null

// Its findings are gone, so there is no light. A run that brought a result has ended, whatever it found.
const ended = (r) => (['passed', 'failed'].includes(r.status) && r.passed + r.failed > 0 ? 'done' : r.status)

// Record of the runs that were deleted for good, for admins: only key data, no results.
export default function DeletedRuns() {
  const { t } = useLang()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    api
      .runsDeleted()
      .then(setRows)
      .catch((err) => setError(requestErrText(t, err.message)))
  }, [t])

  const who = (r) => (r.deleted_by === 'managed' ? t('del.managed') : r.deleted_by || '—')
  const checks = (r) => (r.passed == null ? '—' : t('del.checks', { ok: r.passed, bad: r.failed }))
  const columns = useMemo(
    () => [
      { key: 'status', label: t('sort.status'), sortVal: ended, searchVals: (r) => t('st.' + ended(r)) },
      { key: 'time', label: t('sort.time'), sortVal: (r) => time(r.created_at), searchVals: (r) => `${fmtDateTime(r.created_at)} ${originLabel(t, r.origin)}` },
      { key: 'suite', label: t('sort.suite'), sortVal: (r) => testLabel(r, t), searchVals: (r) => `${testLabel(r, t)} ${r.test_name}` },
      { key: 'target', label: t('runs.address'), sortVal: (r) => r.target, searchVals: (r) => r.target },
      { key: 'checks', label: t('runs.result') },
      { key: 'deleted', label: t('del.when'), sortVal: (r) => time(r.deleted_at), searchVals: (r) => `${fmtDateTime(r.deleted_at)} ${r.deleted_by}` },
    ],
    [t],
  )
  const tv = useTableView(rows || [], columns, { storeKey: 'deleted', initialSort: { key: 'deleted', dir: 'desc' }, firstSize: 25 })

  if (error)
    return (
      <div className="alert alert-warning" role="alert">
        {error}
      </div>
    )
  if (!rows) return <p>{t('runs.loading')}</p>
  return (
    <TableCard
      title={t('del.record')}
      hint={t('del.recordHint')}
      count={tv.total}
      part="deleted-runs"
      search={<TableSearch value={tv.query} onChange={tv.setQuery} placeholder={t('runs.filter')} />}
    >
      <table className="sqa-table sqa-stack">
        <thead>
          <tr>
            {columns.map((c) =>
              c.sortVal ? (
                <SortTh key={c.key} label={c.label} colKey={c.key} sort={tv.sort} onSort={tv.toggleSort} />
              ) : (
                <th key={c.key} scope="col">
                  {c.label}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {tv.view.map((r) => (
            <tr key={r.run_uuid}>
              <td className="text-nowrap">
                <RunStatus status={ended(r)} />
              </td>
              <td>
                <RunTime value={r.created_at} />
                <span className="d-block small sqa-muted">{originLabel(t, r.origin)}</span>
              </td>
              <td>
                <AreaMark name={r.suite} /> {r.test_name || testLabel(r, t) || '—'}
              </td>
              <td className="text-break">{r.target.replace(/^https?:\/\//, '').replace(/\/$/, '') || '—'}</td>
              <td>
                {checks(r)}
                {r.duration_ms != null && <span className="d-block small sqa-muted">{fmtDur(r.duration_ms)}</span>}
              </td>
              <td>
                <RunTime value={r.deleted_at} />
                <span className="d-block small sqa-muted text-break">{who(r)}</span>
              </td>
            </tr>
          ))}
          {tv.total === 0 && (
            <tr className="sqa-table-empty">
              <td colSpan={columns.length}>{t('runs.empty')}</td>
            </tr>
          )}
        </tbody>
      </table>
      <TablePager
        page={tv.page}
        pageCount={tv.pageCount}
        total={tv.total}
        pageSize={tv.pageSize}
        onPage={tv.setPage}
        onPageSize={tv.setPageSize}
        note={rows.length >= FULL ? t('runs.newest', { n: FULL }) : ''}
      />
    </TableCard>
  )
}
