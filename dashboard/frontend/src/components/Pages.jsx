import { useCallback, useEffect, useMemo, useState } from 'react'
import { onAccessChange } from '../accesschange.js'
import { againTarget } from '../again.js'
import { api } from '../api.js'
import { foldersOf } from '../checks.js'
import { useLang } from '../i18n.js'
import { landingUrl } from '../links.js'
import { filterPages, markedOf, pageRows, switched } from '../pagelist.js'
import PageExcludes from './PageExcludes.jsx'
import { ProofNote, SiteOption } from './Proof.jsx'
import { PluginSlot } from './PluginView.jsx'
import { FieldLabel } from './Help.jsx'
import { IconButton, TablePager, TableSearch, useTableView } from './tablekit.jsx'

const HIDDEN_KEY = 'sqa.pagesHint'
const SEARCH_FROM = 6 // pages; a shorter list is seen at a glance
const STATES = ['', 'on', 'off']
const NO_COLUMNS = []
const hintHidden = () => {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1'
  } catch {
    return false
  }
}

// Page "Domains": the pages for the tests, per website one list for all sections, each page switched on or off.
// only: the one website to show; without it view, the website in view, is chosen first. intro: a control's own introduction. start: lets plugins start a test that finds pages (slot pages-bar).
// targets: the domains of a hosted dashboard; the one of the list counts there, not the website in view. openSource: may show the note on Enterprise.
export default function Pages({
  only = '',
  view = '',
  readOnly = false,
  intro = '',
  start = null,
  canStart = false,
  targetUuid = '',
  targets = [],
  openSource = false,
}) {
  const { t, lang } = useLang()
  const [data, setData] = useState(null)
  const [site, setSite] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null) // { added, refused, domain } or { removed } of the last save
  const [failed, setFailed] = useState(false)
  const [state, setState] = useState('')
  const [chosenFolder, setFolder] = useState('')
  const [marks, setMarks] = useState(() => new Set()) // the pages for one action together
  const [sure, setSure] = useState(false) // asks once before several pages are removed
  const [noHint, setNoHint] = useState(hintHidden)
  const load = useCallback(
    () =>
      api
        .pages()
        .then(setData)
        .catch(() => setFailed(true)),
    [],
  )
  useEffect(() => {
    load()
  }, [load])
  const [changes, setChanges] = useState(0) // tells the plugin to load again
  useEffect(
    () =>
      onAccessChange(() => {
        load()
        setChanges((n) => n + 1)
      }),
    [load],
  )

  const domains = (data?.domains || []).filter((d) => !only || d === only)
  const domain = [site, view].find((d) => domains.includes(d)) || domains[0] || ''
  const rows = useMemo(() => pageRows(data, domain), [data, domain])
  const folders = useMemo(() => foldersOf(rows), [rows])
  const folder = folders.some((f) => f.path === chosenFolder) ? chosenFolder : ''
  const [query, setQuery] = useState('')
  const searched = useMemo(() => filterPages(rows, { query, folder }), [rows, query, folder])
  const shown = useMemo(() => filterPages(searched, { state }), [searched, state])
  const table = useTableView(shown, NO_COLUMNS, { storeKey: 'pages', firstSize: 25 })
  const { setPage } = table
  useEffect(() => {
    setPage(0)
  }, [domain, query, folder, state]) // eslint-disable-line react-hooks/exhaustive-deps -- a new choice starts at its first page
  const count = rows.filter((r) => r.on).length
  const filtered = Boolean(query.trim() || folder || state)
  const many = rows.length >= SEARCH_FROM

  const act = async (work) => {
    setBusy(true)
    setFailed(false)
    try {
      await work()
    } catch {
      setFailed(true)
    }
    await load()
    setBusy(false)
  }
  const add = (e) => {
    e.preventDefault()
    if (busy || !text.trim()) return
    act(async () => {
      const r = await api.pagesAdd(text, domain)
      if (r.status !== 'ok') throw new Error('refused')
      setDone({ ...r, domain })
      setText((r.refused || []).join('\n'))
    })
  }
  const turn = (urls, on) => {
    setDone(null)
    setData((d) => switched(d, urls, on))
    return act(async () => {
      const r = await api.pagesActive(urls, on)
      if (r.status !== 'ok') throw new Error('refused')
    })
  }
  const remove = (urls) =>
    act(async () => {
      setDone(null)
      mark(urls, false)
      const r = await api.pagesRemove(urls)
      if (r.status !== 'ok') throw new Error('refused')
      setDone({ removed: r.removed })
    })
  const clear = () => {
    setQuery('')
    setFolder('')
    setState('')
  }
  const hide = () => {
    setNoHint(true)
    try {
      localStorage.setItem(HIDDEN_KEY, '1')
    } catch {
      /* private mode */
    }
  }
  const free = shown.filter((r) => r.from !== 'start')
  const marked = markedOf(shown, marks).map((r) => r.url)
  const mark = (urls, on) => {
    setSure(false)
    setMarks((old) => {
      const next = new Set(old)
      for (const url of urls) on ? next.add(url) : next.delete(url)
      return next
    })
  }
  const bulkTurn = (on) => turn(marked, on).then(() => mark(marked, false))
  const excluded = data?.exclude?.[domain] || []

  return (
    <section id="pages" className="sqa-card p-3 mb-3" style={{ maxWidth: 860 }} aria-labelledby="pages-title">
      <h3 id="pages-title" className="h6">
        {t('pages.title')}
      </h3>
      <p className="sqa-muted">{intro || t('pages.intro')}</p>
      {failed && (
        <div className="alert alert-danger py-2" role="alert">
          {t('pages.failed')}
        </div>
      )}
      {data && !domain && <p className="sqa-muted">{t('pages.noDomain')}</p>}
      {domains.length > 1 && (
        <div className="mb-3">
          <FieldLabel htmlFor="pages-site" help={t('help.pages.site')}>
            {t('pages.site')}
          </FieldLabel>
          <select
            id="pages-site"
            className="form-select"
            value={domain}
            onChange={(e) => {
              setSite(e.target.value)
              setDone(null)
              clear()
            }}
          >
            {domains.map((d) => (
              <SiteOption key={d} site={d} />
            ))}
          </select>
        </div>
      )}
      <ProofNote site={domain} />
      {domain && !readOnly && (
        <form onSubmit={add} className="mb-3">
          <FieldLabel htmlFor="pages-new" help={t('help.pages.add')}>
            {t('pages.add')}
          </FieldLabel>
          <div className="d-flex flex-wrap gap-2 align-items-start">
            <textarea
              id="pages-new"
              className="form-control sqa-grow"
              rows={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) add(e)
              }}
              placeholder={t('pages.addExample')}
            />
            <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>
              {t('pages.save')}
            </button>
          </div>
        </form>
      )}
      {done && (
        <div className={'alert py-2 alert-' + (done.refused?.length ? 'warning' : 'success')} role="status">
          {done.removed === undefined ? t('pages.added', { n: done.added }) : t('pages.removed', { n: done.removed })}
          {done.refused?.length > 0 && (
            <>
              {' '}
              {t('pages.refused', { domain: done.domain })}
              {done.refused.map((r) => (
                <code key={r} className="d-block text-break">
                  {r}
                </code>
              ))}
            </>
          )}
        </div>
      )}
      {domain && !readOnly && start && (
        <PluginSlot
          name="pages-bar"
          start={start}
          canStart={canStart}
          targetUuid={againTarget(targets, domain) || targetUuid}
          domain={domain}
          changes={changes}
        />
      )}
      {domain && (
        <section aria-label={t('pages.list')} className="mb-3">
          <p className="fw-semibold mb-2" role="status">
            {t('pages.count', { n: count, all: rows.length })}
          </p>
          {many && (
            <>
              <div className="d-flex flex-wrap gap-2 mb-2">
                <TableSearch value={query} onChange={setQuery} placeholder={t('pages.search')} />
                {folders.length > 0 && (
                  <select
                    className="form-select form-select-sm w-auto mw-100"
                    aria-label={t('chk.folder')}
                    value={folder}
                    onChange={(e) => setFolder(e.target.value)}
                  >
                    <option value="">{t('chk.folderAll')}</option>
                    {folders.map((f) => (
                      <option key={f.path} value={f.path}>
                        {t('pages.folder', f)}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div className="d-flex flex-wrap gap-2 mb-2" role="group" aria-label={t('pages.filter')}>
                {STATES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={'btn btn-sm btn-outline-secondary' + (state === s ? ' active' : '')}
                    aria-pressed={state === s}
                    onClick={() => setState(s)}
                  >
                    {t('pages.state' + s)} {filterPages(searched, { state: s }).length}
                  </button>
                ))}
              </div>
            </>
          )}
          {filtered && (
            <div className="d-flex flex-wrap gap-2 align-items-center mb-2">
              <span className="small sqa-muted me-auto" role="status">
                {shown.length ? t('pages.hits', { n: shown.length }) : t('pages.noHits')}
              </span>
              <button type="button" className="btn btn-sm btn-link" onClick={clear}>
                {t('pages.clear')}
              </button>
            </div>
          )}
          {shown.length > 0 && (
            <div className="border rounded">
              {!readOnly && free.length > 1 && (
                <div className="d-flex flex-wrap gap-2 align-items-center p-2 px-3 border-bottom" role="group" aria-label={t('pages.several')}>
                  <div className="form-check mb-0 me-auto">
                    <input
                      id="pages-all"
                      type="checkbox"
                      className="form-check-input"
                      ref={(el) => {
                        if (el) el.indeterminate = marked.length > 0 && marked.length < free.length
                      }}
                      checked={marked.length === free.length}
                      disabled={busy}
                      onChange={(e) =>
                        mark(
                          free.map((r) => r.url),
                          e.target.checked,
                        )
                      }
                    />
                    <label className="form-check-label" htmlFor="pages-all">
                      {marked.length ? t('pages.marked', { n: marked.length, all: free.length }) : t('pages.markAll', { n: free.length })}
                    </label>
                  </div>
                  {marked.length > 0 && (
                    <>
                      <button type="button" className="btn btn-sm btn-outline-primary" disabled={busy} onClick={() => bulkTurn(true)}>
                        {t('pages.turnOn')}
                      </button>
                      <button type="button" className="btn btn-sm btn-outline-primary" disabled={busy} onClick={() => bulkTurn(false)}>
                        {t('pages.turnOff')}
                      </button>
                      <button
                        type="button"
                        className={'btn btn-sm ' + (sure ? 'btn-danger' : 'btn-outline-danger')}
                        disabled={busy}
                        onClick={() => (sure ? remove(marked) : setSure(true))}
                      >
                        {sure ? t('pages.removeSure', { n: marked.length }) : t('pages.remove')}
                      </button>
                    </>
                  )}
                </div>
              )}
              <ul className="list-group list-group-flush">
                {table.view.map((r) => (
                  <PageRow
                    key={r.url}
                    row={r}
                    readOnly={readOnly}
                    busy={busy}
                    marked={marks.has(r.url)}
                    onMark={free.length > 1 ? (on) => mark([r.url], on) : null}
                    onTurn={(on) => turn([r.url], on)}
                    onRemove={() => remove([r.url])}
                  />
                ))}
              </ul>
              <TablePager
                page={table.page}
                pageCount={table.pageCount}
                total={table.total}
                pageSize={table.pageSize}
                onPage={table.setPage}
                onPageSize={table.setPageSize}
              />
            </div>
          )}
          {rows.length === 1 && <p className="small sqa-muted mt-2 mb-0">{t('pages.none')}</p>}
        </section>
      )}
      {domain && data.finds && (
        <details className="mb-3">
          <summary>{t('pages.excluded', { n: excluded.length })}</summary>
          <div className="mt-2">
            <PageExcludes domain={domain} readOnly={readOnly} onSaved={load} />
          </div>
        </details>
      )}
      {openSource && !noHint && count > 1 && (
        <div className="alert alert-info d-flex flex-wrap gap-2 justify-content-between align-items-center py-2 mt-3 mb-0">
          <span>
            {t('pages.upgrade')}{' '}
            <a href={landingUrl(lang)} target="_blank" rel="noopener noreferrer">
              {t('pages.more')}
            </a>
          </span>
          <button type="button" className="btn btn-sm btn-link p-0" onClick={hide}>
            {t('pages.hide')}
          </button>
        </div>
      )}
    </section>
  )
}

function PageRow({ row, readOnly, busy, marked, onMark, onTurn, onRemove }) {
  const { t } = useLang()
  const title = row.from === 'start' ? t('pages.start') : row.title
  const name = title ? `${title}, ${row.path}` : row.path
  return (
    <li className="list-group-item d-flex gap-2 align-items-center py-2">
      {!readOnly && onMark && (
        <input
          type="checkbox"
          className={'form-check-input mt-0 flex-shrink-0' + (row.from === 'start' ? ' invisible' : '')}
          aria-label={t('pages.mark', { page: name })}
          checked={marked && row.from !== 'start'}
          disabled={busy || row.from === 'start'}
          onChange={(e) => onMark(e.target.checked)}
        />
      )}
      <div className="flex-grow-1 text-break" style={{ minWidth: 0 }}>
        {title && <div className="fw-semibold">{title}</div>}
        <div className={title ? 'small sqa-muted' : ''}>{row.path}</div>
        <div className="small sqa-muted d-sm-none">{t('pages.from.' + row.from)}</div>
        {row.login && <div className="small sqa-muted">{t('pages.needsLogin')}</div>}
      </div>
      <span className="small sqa-muted text-nowrap d-none d-sm-inline">{t('pages.from.' + row.from)}</span>
      <div className="form-check form-switch mb-0">
        <input
          type="checkbox"
          role="switch"
          className="form-check-input"
          aria-label={t('pages.check', { page: name })}
          checked={row.on}
          disabled={readOnly || busy || row.from === 'start'}
          onChange={(e) => onTurn(e.target.checked)}
        />
      </div>
      {!readOnly && (
        <IconButton
          icon="bi-trash"
          label={`${t('pages.remove')}: ${row.path}`}
          className={'text-danger' + (row.from === 'start' ? ' invisible' : '')}
          disabled={busy || row.from === 'start'}
          onClick={onRemove}
        />
      )}
    </li>
  )
}
