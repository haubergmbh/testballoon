import { useMemo, useState } from 'react'
import { useLang } from '../i18n.js'
import { fmtDur } from '../time.js'
import { CHECK_STATES, checkRows, countStates, folderOf, foldersOf } from '../checks.js'
import { Light } from './ResultBlocks.jsx'
import { TableCard, TablePager, useTableView } from './tablekit.jsx'

// Every check of a run with its result. only: the state shown, '' = all; the numbers above the list set it too.
export default function CheckList({ run, checks, only = '', onOnly }) {
  const { t } = useLang()
  const rows = useMemo(() => checkRows(run, checks, t), [run, checks, t])
  const [chosen, setChosen] = useState('')
  const folders = useMemo(() => foldersOf(rows), [rows])
  const folder = folders.some((f) => f.path === chosen) ? chosen : ''
  const inFolder = useMemo(() => (folder ? rows.filter((r) => folderOf(r.url) === folder) : rows), [rows, folder])
  const counts = countStates(inFolder)
  const order = Object.keys(CHECK_STATES)
  const shown = useMemo(
    () => inFolder.filter((r) => !only || r.state === only).sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state)),
    [inFolder, only],
  ) // eslint-disable-line react-hooks/exhaustive-deps -- order is fixed
  const table = useTableView(shown, [], { storeKey: 'checks', firstSize: 25, printAll: true })
  const timed = rows.some((r) => r.ms != null)
  const chip = (state, label, n) => (
    <button
      key={state}
      type="button"
      className={'btn btn-sm btn-outline-secondary' + (only === state ? ' active' : '')}
      aria-pressed={only === state}
      onClick={() => onOnly(state)}
    >
      {label} {n}
    </button>
  )
  return (
    <TableCard title={t('chk.title')} count={rows.length} part="checks">
      {counts.length > 1 && (
        <div className="sqa-check-filter" role="group" aria-label={t('chk.filter')}>
          {chip('', t('chk.all'), inFolder.length)}
          {counts.map((c) => chip(...c))}
        </div>
      )}
      {folders.length > 0 && (
        <select
          className="form-select form-select-sm w-auto mw-100 mx-3 mb-2"
          aria-label={t('chk.folder')}
          value={folder}
          onChange={(e) => setChosen(e.target.value)}
        >
          <option value="">{t('chk.folderAll')}</option>
          {folders.map((f) => (
            <option key={f.path} value={f.path}>
              {t('chk.folderOf', f)}
            </option>
          ))}
        </select>
      )}
      <table className="sqa-table sqa-stack sqa-checks">
        <thead>
          <tr>
            <th scope="col">{t('chk.what')}</th>
            <th scope="col">{t('chk.outcome')}</th>
            {timed && (
              <th scope="col" className="sqa-wide">
                {t('chk.time')}
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {table.view.map((r) => (
            <tr key={r.key} data-state={r.state}>
              <td className="sqa-cell-page text-break">
                {r.title}
                {r.sub && <div className="small sqa-muted">{r.sub}</div>}
                {r.steps.length > 0 && (
                  <details className="small" open={r.state === 'failed'}>
                    <summary>
                      {t('chk.steps')} ({r.steps.length})
                    </summary>
                    <ol className="mb-0 ps-3">
                      {r.steps.map((s, i) => (
                        <li key={i}>
                          {s.name}
                          {s.failed && (
                            <>
                              {' '}
                              <Light state="down" label={t('chk.s.failed')} compact />
                            </>
                          )}
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
              </td>
              <td>
                <Light state={r.light} label={r.label} />
                {r.result && <div className="small sqa-muted">{r.result}</div>}
                {r.note && <div className="small text-break">{r.note}</div>}
              </td>
              {timed && <td className="sqa-wide sqa-muted text-nowrap">{r.ms == null ? '—' : fmtDur(r.ms)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <TablePager
        page={table.page}
        pageCount={table.pageCount}
        total={table.total}
        pageSize={table.pageSize}
        onPage={table.setPage}
        onPageSize={table.setPageSize}
      />
    </TableCard>
  )
}
