import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { fmtDateTime } from '../time.js'
import { siteOf } from '../site.js'
import { VERDICT_BADGE, compareScore } from '../viewspec/compare.js'
import { ActionMenu, IconButton, TableCard, TablePager, TableSearch, useTableView } from './tablekit.jsx'

// Saved comparisons of one section, newest first.
export default function CompareList({ section, readOnly, onOpen, onNew }) {
  const { t } = useLang()
  const [data, setData] = useState(null)
  const [failed, setFailed] = useState(false)
  const [hidden, setHidden] = useState(false)

  const load = useCallback(
    () =>
      api
        .compareList(section, hidden)
        .then((r) => {
          setData(r)
          setFailed(false)
        })
        .catch(() => setFailed(true)),
    [section, hidden],
  )
  useEffect(() => {
    load()
  }, [load])

  const items = useMemo(
    () =>
      (data ? data.compares : []).map((c) => {
        const runs = c.run_uuids.map((u) => data.runs[u]).filter(Boolean)
        return {
          ...c,
          dates: runs.map((r) => fmtDateTime(r.created_at)),
          sites: [...new Set(runs.map((r) => siteOf(r.target)).filter(Boolean))],
          verdict: runs.length === c.run_uuids.length ? compareScore(section, runs).verdict : '',
        }
      }),
    [data, section],
  )
  const columns = useMemo(() => [{ key: 'name', searchVals: (c) => [c.name, ...c.dates, ...c.sites] }], [])
  const tv = useTableView(items, columns, { storeKey: 'compares' })
  const toggle = (c) => (c.hidden ? api.unhide('compare', [c.uuid]) : api.hide('compare', [c.uuid])).then(load).catch(() => setFailed(true))

  return (
    <TableCard
      title={t('cmp.listTitle')}
      count={data ? items.length : null}
      search={items.length > 0 && <TableSearch value={tv.query} onChange={tv.setQuery} placeholder={t('cmp.filter')} />}
      menu={<ActionMenu items={[{ icon: 'bi-eye', label: t('runs.showHidden'), pressed: hidden, onClick: () => setHidden(!hidden) }]} />}
      action={
        <button type="button" className="btn btn-sm btn-primary" onClick={onNew}>
          {t('cmp.new1')}
        </button>
      }
    >
      {failed && (
        <div className="alert alert-warning mx-3" role="alert">
          {t('cmp.loadFailed')}
        </div>
      )}
      {!data && !failed && <p className="sqa-table-text">{t('runs.loading')}</p>}
      {data && items.length === 0 && <p className="sqa-table-text">{t('cmp.empty')}</p>}
      {items.length > 0 && (
        <>
          <table className="sqa-table sqa-stack">
            <thead>
              <tr>
                <th scope="col">{t('lib.name')}</th>
                <th scope="col">{t('runs.result')}</th>
                <th scope="col">{t('runs.title')}</th>
                <td></td>
              </tr>
            </thead>
            <tbody>
              {tv.view.map((c) => (
                <tr key={c.uuid} className={'sqa-row-click' + (c.hidden ? ' sqa-row-hidden' : '')} onClick={() => onOpen(c.uuid)}>
                  <td>
                    <strong>{c.name}</strong>
                    {c.hidden && <span className="small sqa-muted ms-2">{t('runs.hidden')}</span>}
                    {c.evals > 0 && (
                      <span className="small sqa-muted d-block">
                        <i className="bi bi-stars" aria-hidden="true"></i> {t('ai.evalTitle')}
                        {c.evals > 1 ? ` (${c.evals})` : ''}
                      </span>
                    )}
                  </td>
                  <td className={c.verdict ? undefined : 'sqa-wide'}>
                    {c.verdict ? <span className={'badge ' + VERDICT_BADGE[c.verdict]}>{t('cmp.v.' + c.verdict)}</span> : '—'}
                  </td>
                  <td>
                    {t('cmp.runCount', { n: c.run_uuids.length })}
                    {c.sites.length > 0 && ' · ' + c.sites.join(' · ')}
                    <span className="small sqa-muted sqa-wide d-block">{c.dates.join(' · ')}</span>
                  </td>
                  <td className="sqa-row-actions" onClick={(e) => e.stopPropagation()}>
                    <IconButton icon="bi-search" label={t('cmp.show') + ' — ' + c.name} onClick={() => onOpen(c.uuid)} />
                    <ActionMenu
                      label={t('table.more') + ' — ' + c.name}
                      items={[
                        !readOnly && {
                          icon: c.hidden ? 'bi-eye' : 'bi-eye-slash',
                          label: t(c.hidden ? 'runs.restore' : 'runs.hide'),
                          onClick: () => toggle(c),
                        },
                      ]}
                    />
                  </td>
                </tr>
              ))}
              {tv.total === 0 && (
                <tr className="sqa-table-empty">
                  <td colSpan={4}>{t('runs.empty')}</td>
                </tr>
              )}
            </tbody>
          </table>
          <TablePager page={tv.page} pageCount={tv.pageCount} total={tv.total} pageSize={tv.pageSize} onPage={tv.setPage} onPageSize={tv.setPageSize} />
        </>
      )}
    </TableCard>
  )
}
