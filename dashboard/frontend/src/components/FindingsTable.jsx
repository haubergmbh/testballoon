import { useEffect, useMemo, useState } from 'react'
import { useLang } from '../i18n.js'
import { PluginSlot } from './PluginView.jsx'
import { ownWords } from '../ownfindings.js'
import { registry } from '../plugins.js'
import { referenceOf } from '../references.js'
import { sectionOf } from '../routes.js'
import Help from './Help.jsx'
import { ActionMenu, SortTh, TablePager, TableSearch, useTableView } from './tablekit.jsx'

// Same colours as the traffic light.
const SEV_CLASS = { critical: 'down', high: 'down', medium: 'warn', low: 'unknown', info: 'unknown' }
const SEV_RANK = { critical: 0, high: 1, medium: 2, low: 3, info: 4 }

// The runner prefixes non-desktop findings with `[<preset>]` (see runner/suites/_fixtures.mjs). Derive the browser/device
// from that prefix so the dashboard can filter by it; unprefixed = desktop (the Chrome baseline).
function deviceOf(f) {
  const m = /^\[([a-z0-9]+)\]/.exec(f && f.name ? f.name : '')
  return m ? m[1] : 'desktop'
}

// Low and info findings of an area: what the person chose last, else shown only for SEO, where most advice is of that kind.
const lowKey = (section) => 'sqa.findings.low.' + section
function lowWanted(section) {
  try {
    const stored = window.localStorage.getItem(lowKey(section))
    if (stored) return stored === '1'
  } catch {
    /* no storage: the default */
  }
  return section === 'lighthouse'
}

// The reference of a finding; where there is more to say, a click explains it and leads to the official rule.
function Reference({ finding }) {
  const { t } = useLang()
  const ref = referenceOf(finding, t)
  if (!ref) return finding.reference
  const text = (
    <>
      {ref.why && <span className="d-block">{ref.why}</span>}
      {ref.todo && <span className="d-block mt-1">{ref.todo}</span>}
      {ref.links.map((l) => (
        <a key={l.href} className="d-block mt-2" href={l.href} target="_blank" rel="noopener noreferrer">
          {l.text}
        </a>
      ))}
    </>
  )
  return (
    <Help label={ref.title || finding.name} text={text}>
      {ref.label}
    </Help>
  )
}

// Findings register for a selected security/accessibility run. Sortable/searchable/paged, and findings can
// be hidden individually or grouped (bulk-select), in this run or for good (onIgnore) — reversible; Show hidden brings
// them back with Restore. Single findings are never deleted.
export default function FindingsTable({ findings, suite, readOnly = false, onHide, onIgnore, onRestore }) {
  const [sel, setSel] = useState(() => new Set())
  // low/info (incl. console warnings) are collapsed by default so the user isn't drowned in cosmetic
  // noise — a checkbox reveals them; high/medium always show.
  const section = sectionOf(suite)
  const [lowChoice, setLowChoice] = useState({}) // by area, a stored choice is read below
  const showLowInfo = useMemo(() => lowChoice[section] ?? lowWanted(section), [lowChoice, section])
  function setShowLowInfo(on) {
    setLowChoice((c) => ({ ...c, [section]: on }))
    try {
      window.localStorage.setItem(lowKey(section), on ? '1' : '0')
    } catch {
      /* ignore private-mode storage errors */
    }
  }
  const [deviceFilter, setDeviceFilter] = useState('') // '' = all browsers/devices

  // Drop stale selections whenever the finding set changes (new run, or after a hide/restore refetch).
  useEffect(() => {
    setSel(new Set())
  }, [findings])

  const all = findings || []
  // Typed security enrichment: only security findings carry CWE/OWASP/CVSS. Show those columns
  // only when at least one finding has them, so QA/a11y/perf registers stay unchanged (no empty columns).
  const hasRisk = useMemo(() => all.some((f) => f.cwe || f.owasp || f.cvss != null), [all])
  // Browser/device presets present in this run's findings (for the filter dropdown), stable order.
  const deviceOptions = useMemo(() => {
    const present = new Set(all.map(deviceOf))
    return ['desktop', 'firefox', 'safari', 'iphone', 'pixel'].filter((d) => present.has(d))
  }, [all])
  const lowInfoCount = useMemo(
    () => all.filter((f) => (SEV_RANK[f.severity] ?? 9) >= 3 && (!deviceFilter || deviceOf(f) === deviceFilter)).length,
    [all, deviceFilter],
  )
  const shown = useMemo(
    () => all.filter((f) => (showLowInfo || (SEV_RANK[f.severity] ?? 9) <= 2) && (!deviceFilter || deviceOf(f) === deviceFilter)),
    [all, showLowInfo, deviceFilter],
  )

  const { t: text } = useLang()
  const columns = useMemo(() => {
    const cols = [
      { key: 'severity', sortVal: (f) => SEV_RANK[f.severity] ?? 9, searchVals: (f) => f.severity },
      { key: 'tool', sortVal: (f) => f.tool, searchVals: (f) => f.tool },
      { key: 'title', sortVal: (f) => ownWords(f, text).name, searchVals: (f) => ownWords(f, text).name },
      { key: 'url', sortVal: (f) => f.url, searchVals: (f) => f.url },
      { key: 'reference', sortVal: (f) => f.reference, searchVals: (f) => f.reference },
    ]
    if (hasRisk) {
      cols.push(
        { key: 'cwe', sortVal: (f) => f.cwe || '', searchVals: (f) => (f.cwe ? 'CWE-' + f.cwe : '') },
        { key: 'owasp', sortVal: (f) => f.owasp || '', searchVals: (f) => f.owasp },
        { key: 'cvss', sortVal: (f) => (f.cvss == null ? -1 : Number(f.cvss)), searchVals: (f) => f.cvss },
      )
    }
    return cols
  }, [hasRisk, text])

  const t = useTableView(shown, columns, {
    printAll: true,
    storeKey: 'findings',
    initialSort: { key: 'severity', dir: 'asc' },
  })

  if (all.length === 0) {
    return <p className="sqa-muted mb-0">{text('find.none')}</p>
  }

  const pageIds = t.view.map((f) => f.id)
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => sel.has(id))
  function toggle(id) {
    setSel((s) => {
      const n = new Set(s)
      n.has(id) ? n.delete(id) : n.add(id)
      return n
    })
  }
  function toggleAll() {
    setSel((s) => {
      const n = new Set(s)
      if (allOnPage) pageIds.forEach((id) => n.delete(id))
      else pageIds.forEach((id) => n.add(id))
      return n
    })
  }
  const heads = [
    ['severity', 'find.severity'],
    ['title', 'find.title'],
    ['url', 'find.url'],
    ['tool', 'find.tool'],
    ['reference', 'find.reference'],
  ].map(([key, label]) => ({ key, label: text(label) }))
  if (hasRisk) heads.push({ key: 'cwe', label: 'CWE' }, { key: 'owasp', label: 'OWASP' }, { key: 'cvss', label: 'CVSS' })
  const selIds = [...sel]
  const selRows = all.filter((f) => sel.has(f.id))

  return (
    <>
      <div className="d-flex align-items-center justify-content-between mb-2 gap-2 flex-wrap">
        <div className="d-flex align-items-center gap-3 flex-wrap">
          <TableSearch value={t.query} onChange={t.setQuery} placeholder={text('find.filter')} />
          {deviceOptions.length > 1 && (
            <select
              className="form-select form-select-sm w-auto"
              value={deviceFilter}
              onChange={(e) => setDeviceFilter(e.target.value)}
              aria-label={text('find.device')}
            >
              <option value="">{text('find.allDevices')}</option>
              {deviceOptions.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          )}
          {lowInfoCount > 0 && !showLowInfo && <span className="small sqa-muted d-none d-print-inline">{text('find.lowLeftOut', { n: lowInfoCount })}</span>}
          {lowInfoCount > 0 && (
            <label className="form-check-label small sqa-muted d-flex d-print-none align-items-center gap-1 m-0">
              <input type="checkbox" className="form-check-input mt-0" checked={showLowInfo} onChange={(e) => setShowLowInfo(e.target.checked)} />
              {text('find.showLow', { n: lowInfoCount })}
            </label>
          )}
        </div>
        {selIds.length > 0 && onHide && (
          <div className="d-flex align-items-center gap-2">
            <span className="small sqa-muted">{text('find.selected', { n: selIds.length })}</span>
            <button className="btn btn-sm btn-outline-secondary" onClick={() => onHide(selIds)}>
              {text('find.hideSelected')}
            </button>
            {onIgnore && (
              <button className="btn btn-sm btn-outline-secondary" onClick={() => onIgnore(selRows)}>
                {text('ign.hideSelected')}
              </button>
            )}
            <button className="btn btn-sm btn-outline-success" onClick={() => onRestore(selRows)}>
              {text('find.restoreSelected')}
            </button>
          </div>
        )}
      </div>
      <table className={'sqa-table sqa-stack sqa-table--flush' + (hasRisk ? ' sqa-table--risk' : '') + (t.view.length ? '' : ' d-print-none')}>
        <thead>
          <tr>
            <td className="sqa-row-check">
              <input type="checkbox" className="form-check-input" checked={allOnPage} onChange={toggleAll} aria-label={text('find.selectPage')} />
            </td>
            {heads.map((c) => (
              <SortTh key={c.key} label={c.label} colKey={c.key} sort={t.sort} onSort={t.toggleSort} />
            ))}
            <td></td>
          </tr>
        </thead>
        <tbody>
          {t.view.map((f) => (
            <tr key={f.id} className={f.hidden ? 'sqa-row-hidden' : ''}>
              <td className="sqa-row-check">
                <input type="checkbox" className="form-check-input" checked={sel.has(f.id)} onChange={() => toggle(f.id)} aria-label={text('find.select')} />
              </td>
              <td>
                <span className={'sqa-light sqa-light--' + (SEV_CLASS[f.severity] || 'unknown')}>
                  {SEV_CLASS[f.severity] ? text('sev.' + f.severity) : f.severity}
                </span>
                {f.hidden && <span className="small sqa-muted ms-2">{text(f.ignore_uuid ? 'ign.hidden' : 'find.hidden')}</span>}
              </td>
              <td className="sqa-cell-main">
                <strong>{ownWords(f, text).name}</strong>
                {f.detail && (
                  <span className="small sqa-muted sqa-wide sqa-clip" title={ownWords(f, text).detail}>
                    {ownWords(f, text).detail}
                  </span>
                )}
              </td>
              <td className="sqa-cell-page">{f.url}</td>
              <td className="sqa-wide sqa-muted">{f.tool}</td>
              <td className="sqa-wide sqa-muted">
                <Reference finding={f} />
              </td>
              {hasRisk && <td className="sqa-wide sqa-muted text-nowrap">{f.cwe ? 'CWE-' + f.cwe : '—'}</td>}
              {hasRisk && <td className="sqa-wide sqa-muted">{f.owasp || '—'}</td>}
              {hasRisk && <td className="sqa-wide sqa-muted">{f.cvss == null ? '—' : Number(f.cvss).toFixed(1)}</td>}
              <td className="sqa-row-actions">
                <ActionMenu
                  label={text('table.more') + ' — ' + ownWords(f, text).name}
                  items={
                    onHide
                      ? f.hidden
                        ? [{ icon: 'bi-eye', label: text('find.restore'), onClick: () => onRestore([f]) }]
                        : [
                            { icon: 'bi-eye-slash', label: text('find.hide'), onClick: () => onHide([f.id]) },
                            onIgnore && { icon: 'bi-slash-circle', label: text('ign.hide'), onClick: () => onIgnore([f]) },
                          ]
                      : []
                  }
                >
                  {!readOnly && !f.hidden && registry.slots['finding-actions'].length > 0 && (
                    <PluginSlot name="finding-actions" finding={{ id: f.id, name: f.name }} suite={suite} menu />
                  )}
                </ActionMenu>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <TablePager page={t.page} pageCount={t.pageCount} total={t.total} pageSize={t.pageSize} onPage={t.setPage} onPageSize={t.setPageSize} />
    </>
  )
}
