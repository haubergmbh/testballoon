import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useLang } from '../i18n.js'

// Shared client-side table controls for the tables: free-text filter → column sort →
// paging, over the already-loaded rows. `columns` describe how to sort/search each column:
//   [{ key, sortVal(row) => number|string|null, searchVals(row) => string | string[] }]
// Sorting/searching happen in the browser; server-side filters (suite, base URL) shape the row set.

export const PAGE_SIZES = [5, 15, 25, 50, 100]
const DEFAULT_PAGE_SIZE = 5

function cmp(a, b) {
  if (a == null && b == null) return 0
  if (a == null) return 1 // nulls/blanks sort last regardless of direction flip below
  if (b == null) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
}

function loadPageSize(storeKey, first) {
  try {
    const v = parseInt(window.localStorage.getItem('sqa.pageSize.' + storeKey), 10)
    return PAGE_SIZES.includes(v) ? v : first
  } catch {
    return first
  }
}

// True while the browser prints. The page must have changed before beforeprint returns, so React may not wait.
export function usePrinting() {
  const [printing, setPrinting] = useState(false)
  useEffect(() => {
    const on = () => flushSync(() => setPrinting(true))
    const off = () => setPrinting(false)
    window.addEventListener('beforeprint', on)
    window.addEventListener('afterprint', off)
    return () => {
      window.removeEventListener('beforeprint', on)
      window.removeEventListener('afterprint', off)
    }
  }, [])
  return printing
}

// printAll: print every row, not only the page in view (results; lists of runs stay short).
export function useTableView(
  rows,
  columns,
  { storeKey = 'default', initialSort = null, groupOf = null, firstSize = DEFAULT_PAGE_SIZE, printAll = false } = {},
) {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState(initialSort) // { key, dir: 'asc'|'desc' } | null
  const [screenPage, setPage] = useState(0)
  const [screenSize, setPageSizeRaw] = useState(() => loadPageSize(storeKey, firstSize))
  const all = usePrinting() && printAll
  const page = all ? 0 : screenPage

  function setPageSize(n) {
    setPageSizeRaw(n)
    try {
      window.localStorage.setItem('sqa.pageSize.' + storeKey, String(n))
    } catch {
      /* ignore private-mode storage errors */
    }
  }

  function toggleSort(key) {
    setSort((s) => (s && s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }))
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return rows
    return rows.filter((r) =>
      columns.some((c) => {
        if (!c.searchVals) return false
        const v = c.searchVals(r)
        return (Array.isArray(v) ? v : [v]).some((s) =>
          String(s ?? '')
            .toLowerCase()
            .includes(q),
        )
      }),
    )
  }, [rows, columns, query])

  const sorted = useMemo(() => {
    if (!sort) return filtered
    const col = columns.find((c) => c.key === sort.key)
    if (!col || !col.sortVal) return filtered
    const dir = sort.dir === 'desc' ? -1 : 1
    return [...filtered].sort((a, b) => dir * cmp(col.sortVal(a), col.sortVal(b)))
  }, [filtered, columns, sort])

  // Stable: inside a group the chosen order stays. Rows without a group come last.
  const grouped = useMemo(() => {
    if (!groupOf) return sorted
    return [...sorted].sort((a, b) => cmp(groupOf(a) || null, groupOf(b) || null))
  }, [sorted, groupOf])

  const total = grouped.length
  const pageSize = all ? Math.max(1, total) : screenSize
  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  // Keep the current page in range when the row set / filter / page size shrink it.
  useEffect(() => {
    if (!all && page > pageCount - 1) setPage(pageCount - 1)
  }, [all, page, pageCount])

  const view = useMemo(() => (all ? grouped : grouped.slice(page * pageSize, page * pageSize + pageSize)), [all, grouped, page, pageSize])

  return { rows: grouped, view, total, page, pageCount, pageSize, setPageSize, setPage, query, setQuery, sort, toggleSort, setSort }
}

// A sortable column head.
export function SortTh({ label, colKey, sort, onSort, className = '' }) {
  const active = Boolean(sort && sort.key === colKey)
  const up = active && sort.dir === 'asc'
  return (
    <th scope="col" className={className} aria-sort={active ? (up ? 'ascending' : 'descending') : undefined}>
      <button type="button" className={'sqa-sort' + (active ? ' active' : '')} onClick={() => onSort(colKey)}>
        {label}
        {active && <i className={'bi ' + (up ? 'bi-arrow-up-short' : 'bi-arrow-down-short')} aria-hidden="true"></i>}
      </button>
    </th>
  )
}

// The free-text filter of a table.
export function TableSearch({ value, onChange, placeholder }) {
  const { t } = useLang()
  return (
    <div className="sqa-table-search">
      <i className="bi bi-funnel" aria-hidden="true"></i>
      <input
        type="search"
        value={value}
        placeholder={placeholder || t('table.filter')}
        onChange={(e) => onChange(e.target.value)}
        aria-label={t('table.filterLabel')}
      />
    </div>
  )
}

// A quiet button that shows only an icon; label is its accessible name and tooltip.
export function IconButton({ icon, label, className = '', ...rest }) {
  return (
    <button type="button" className={'sqa-icon-btn ' + className} aria-label={label} title={label} {...rest}>
      <i className={'bi ' + icon} aria-hidden="true"></i>
    </button>
  )
}

const MENU_GAP = 4

// The actions of a row or a table behind one button, also offered to plugins. items: { icon, label, onClick,
// danger, disabled, title, pressed, className }, falsy ones are skipped, so callers leave out what the account may not do.
// children: buttons of plugins. text: a labelled button instead of the three dots, on phones only its icon.
export function ActionMenu({ items = [], label, text = '', icon = 'bi-plus-lg', className = '', disabled = false, children }) {
  const { t } = useLang()
  const id = useId()
  const [open, setOpen] = useState(false)
  const button = useRef(null)
  const menu = useRef(null)
  const shown = items.filter(Boolean)

  // Top layer: neither the card nor a scrolling table cuts the menu off.
  useLayoutEffect(() => {
    if (!open) return undefined
    const el = menu.current
    el.showPopover()
    const place = () => {
      const at = button.current.getBoundingClientRect()
      const below = at.bottom + MENU_GAP
      const fits = below + el.offsetHeight <= window.innerHeight
      el.style.left = Math.max(MENU_GAP, Math.min(at.right, window.innerWidth - MENU_GAP) - el.offsetWidth) + 'px'
      // Kept in the window even when the button itself has left it.
      const top = fits ? below : at.top - MENU_GAP - el.offsetHeight
      el.style.top = Math.max(MENU_GAP, Math.min(top, window.innerHeight - MENU_GAP - el.offsetHeight)) + 'px'
    }
    place()
    const first = el.querySelector('button:not(:disabled)')
    if (first) first.focus({ preventScroll: true })

    const outside = (e) => {
      if (!el.contains(e.target) && !button.current.contains(e.target)) setOpen(false)
    }
    const key = (e) => {
      if (e.key === 'Escape') {
        setOpen(false)
        button.current.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', key)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    const moved = new ResizeObserver(place) // content above that loads later moves the button
    moved.observe(document.body)
    return () => {
      moved.disconnect()
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', key)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open])

  if (!shown.length && !children) return null
  const name = label || text || t('table.more')
  // Closes on every choice, also when a plugin stops the event. Not at once: React would remove the button before its own click.
  const done = (e) => {
    if (!e.target.closest('button')) return
    button.current.focus({ preventScroll: true })
    setTimeout(() => setOpen(false))
  }
  return (
    <span className="sqa-menu-anchor">
      <button
        ref={button}
        type="button"
        className={text ? className : 'sqa-icon-btn ' + className}
        disabled={disabled}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={name}
        title={text ? undefined : name}
        onClick={() => setOpen(!open)}
      >
        {text ? (
          <>
            <i className={'bi ' + icon} aria-hidden="true"></i>
            <span className="sqa-wide">
              {' '}
              {text} <i className="bi bi-chevron-down" aria-hidden="true"></i>
            </span>
          </>
        ) : (
          <i className="bi bi-three-dots" aria-hidden="true"></i>
        )}
      </button>
      {open && (
        <div ref={menu} id={id} popover="manual" className="sqa-action-menu" role="group" aria-label={name} onClickCapture={done}>
          {shown
            .filter((i) => !i.danger)
            .map((i) => (
              <MenuButton key={i.label} item={i} />
            ))}
          {children}
          {shown
            .filter((i) => i.danger)
            .map((i) => (
              <MenuButton key={i.label} item={i} />
            ))}
        </div>
      )}
    </span>
  )
}

function MenuButton({ item }) {
  return (
    <button
      type="button"
      className={(item.danger ? 'sqa-menu-danger ' : '') + (item.className || '')}
      disabled={item.disabled}
      title={item.title}
      aria-pressed={item.pressed}
      onClick={item.onClick}
    >
      <i className={'bi ' + (item.pressed ? 'bi-check2' : item.icon)} aria-hidden="true"></i> {item.label}
    </button>
  )
}

// Choices that replace the column heads on phones, for the menu of a table. columns: [{ key, label }].
export function sortItems(columns, sort, onSort, t) {
  return columns.map((c) => {
    const active = Boolean(sort && sort.key === c.key)
    return {
      icon: active ? (sort.dir === 'asc' ? 'bi-arrow-up-short' : 'bi-arrow-down-short') : 'bi-arrow-down-up',
      label: t('table.sortBy', { name: c.label }),
      onClick: () => onSort(c.key),
      className: 'd-md-none',
    }
  })
}

// Card around a table: title with the number of entries, filter, menu and the main action in one line.
export function TableCard({ title, count = null, hint = '', search, menu, action, className = '', part, children }) {
  return (
    <section className={'sqa-card sqa-card--table mb-3 ' + className} data-part={part}>
      <div className="sqa-table-head">
        <div className="me-auto">
          <h2 className="h6 mb-0">
            {title}
            {count != null && <span className="sqa-table-count"> {count}</span>}
          </h2>
          {hint && <div className="small sqa-muted">{hint}</div>}
        </div>
        {search}
        {menu}
        {action}
      </div>
      {children}
    </section>
  )
}

const FAILED = ['failed', 'error', 'timed_out']
const WAITING = ['queued', 'dispatched']

// State of a run or job in a table: icon, word and colour. Unknown states stay neutral, never "passed".
export function StatusMark({ status, label }) {
  const s = String(status || '').toLowerCase()
  const failed = FAILED.includes(s)
  const passed = s === 'passed'
  const icon = passed
    ? 'bi-check-circle-fill'
    : failed
      ? 'bi-x-circle-fill'
      : WAITING.includes(s)
        ? 'bi-clock'
        : s === 'done'
          ? 'bi-check-circle'
          : 'bi-dash-circle'
  return (
    <span className={'sqa-status' + (passed ? ' sqa-status--ok' : failed ? ' sqa-status--down' : '')}>
      {s === 'running' ? <span className="spinner-border" aria-hidden="true" /> : <i className={'bi ' + icon} aria-hidden="true"></i>}
      {label}
    </span>
  )
}

// Foot of a table: which entries are shown, entries per page, page arrows. Stays away while everything fits on the smallest page.
export function TablePager({ page, pageCount, total, pageSize, onPage, onPageSize, note = '' }) {
  const { t } = useLang()
  const id = useId()
  const pages = Math.max(1, pageCount || 1)
  const small = total <= PAGE_SIZES[0]
  if (small && !note) return null
  return (
    <nav className="sqa-table-foot" aria-label={t('runs.page', { p: page + 1, n: pages })}>
      <span className="me-auto">
        {total > 0 && t('table.range', { from: page * pageSize + 1, to: Math.min(total, (page + 1) * pageSize), n: total })}
        {total > 0 && note && ' · '}
        {note}
      </span>
      {!small && (
        <>
          <label className="visually-hidden" htmlFor={id}>
            {t('runs.perPage')}
          </label>
          <select id={id} value={pageSize} onChange={(e) => onPageSize(parseInt(e.target.value, 10))}>
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {t('table.perPage', { n })}
              </option>
            ))}
          </select>
          <IconButton icon="bi-chevron-left" label={t('runs.prevPage')} disabled={page <= 0} onClick={() => onPage(page - 1)} />
          <span aria-live="polite">
            <span className="visually-hidden">{t('runs.page', { p: page + 1, n: pages })}</span>
            <span aria-hidden="true">
              {page + 1} / {pages}
            </span>
          </span>
          <IconButton icon="bi-chevron-right" label={t('runs.nextPage')} disabled={page >= pages - 1} onClick={() => onPage(page + 1)} />
        </>
      )}
    </nav>
  )
}
