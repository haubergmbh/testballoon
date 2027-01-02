import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, screenshotUrl } from '../api.js'
import SitemapGraph from './SitemapGraph.jsx'
import AnnotateModal from './AnnotateModal.jsx'
import MarkupOverlay from './MarkupOverlay.jsx'
import { PluginSlot } from './PluginView.jsx'
import { useLang } from '../i18n.js'
import { requestErrText } from '../runerror.js'
import { testLabel } from '../runtests.js'
import { fmtDateTime } from '../time.js'
import { shotDevice, collapseShots } from '../gallery/variants.js'

// Per-run screenshot gallery. Mosaic grid (full-width, sizable tiles, per-tile info +
// annotation marker + inline markup preview + changed-vs-previous "!" marker) and an expandable sitemap.
const PAGE_SIZES = [25, 50, 100]
const TILE = { S: 240, M: 340, L: 460 }
// Fixed max thumbnail height per tile size (tall full-page shots are clipped to this + a bottom fade).
const TILE_MAXH = { S: 360, M: 500, L: 680 }
// CSS to clamp the note preview to 4 lines.
const CLAMP4 = { display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflow: 'hidden' }

// Hamming distance between two equal-length hex pHash strings (bit differences). 64 = totally different.
function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return 999
  let d = 0
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16)
    while (x) {
      d += x & 1
      x >>= 1
    }
  }
  return d
}

// Why pages of the website have no picture (kpis.pictures of a saved test), '' when none is missing.
const ENDED = { limit: 'gal.moreLimit', time: 'gal.moreTime', size: 'gal.moreSize' }
export function missingPictures(about, t) {
  if (!about) return ''
  const { ended, gated = 0, taken = 0, most = 0 } = about
  return [ENDED[ended] && t(ENDED[ended], { n: taken, most }), gated > 0 && t(gated === 1 ? 'gal.gated1' : 'gal.gated', { n: gated })].filter(Boolean).join(' ')
}

// Screenshot grouping (device detection, base-URL normalisation, param-variant collapse) lives in
// ../gallery/variants.js (pure + unit-tested); this component renders the resulting tiles + switcher.

export default function Gallery({ runUuid, includeHidden, runs = [], readOnly = false, off = false, crawl = false, pictures = null, onEmpty }) {
  const { t: tr } = useLang()
  const [shots, setShots] = useState([])
  const [annos, setAnnos] = useState({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [annotate, setAnnotate] = useState(null) // { shot, edit }
  const [info, setInfo] = useState(null)
  const [view, setView] = useState('mosaic')
  const [pageSize, setPageSize] = useState(25)
  const [page, setPage] = useState(0)
  const [tile, setTile] = useState('M')
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [annotatedOnly, setAnnotatedOnly] = useState(false)
  const [hideNotes, setHideNotes] = useState(false)
  const [showHidden, setShowHidden] = useState(false) // reveal per-screen soft-hidden shots (own toggle)
  const [only, setOnly] = useState(null) // group keys a plugin limits the view to (slot shots-bar), null = all
  const [deviceFilter, setDeviceFilter] = useState('') // '' = all browsers/devices
  const [baselineRun, setBaselineRun] = useState('') // '' = auto (previous-run, backend); else a chosen run
  const [sensitivity, setSensitivity] = useState(5) // pHash Hamming tolerance; 0 = exact sha
  const [baseShots, setBaseShots] = useState(null) // baseline run's shots by group_key (when baselineRun set)
  const [dims, setDims] = useState([]) // effective query-parameter dimensions; [] = off
  const [variantSel, setVariantSel] = useState({}) // per base-group: chosen variant value to show ('' = Standard)

  // Always fetch WITH hidden shots so the per-screen "Show hidden" toggle + eye un-hide work without a
  // refetch; the local `showHidden` state filters them client-side.
  function reload() {
    api
      .screenshots(runUuid, true)
      .then((rows) => setShots(Array.isArray(rows) ? rows : []))
      .catch(() => {})
    api
      .annotations(runUuid)
      .then((m) => setAnnos(m && typeof m === 'object' ? m : {}))
      .catch(() => setAnnos({}))
  }

  // Hide/un-hide a single page capture (soft, reversible), then refresh the grid.
  function toggleHideShot(s) {
    const act = s.hidden ? api.unhide('screenshot', [s.id]) : api.hide('screenshot', [s.id])
    act.then(reload).catch(() => {})
  }

  useEffect(() => {
    if (!runUuid) return undefined
    let alive = true
    setLoading(true)
    setError(null)
    setPage(0)
    api
      .annotations(runUuid)
      .then((m) => alive && setAnnos(m && typeof m === 'object' ? m : {}))
      .catch(() => {})
    // Effective param-dimensions for variant grouping; owner-scoped signed read. Best-effort:
    // on any failure → [] = no grouping.
    api
      .sqaConfigRead('paramdimensions')
      .then((r) => {
        if (alive) setDims(Array.isArray(r && r.config && r.config.dimensions) ? r.config.dimensions : [])
      })
      .catch(() => alive && setDims([]))
    api
      .screenshots(runUuid, true)
      .then((rows) => {
        if (!alive) return
        setShots(Array.isArray(rows) ? rows : [])
        if (onEmpty && Array.isArray(rows) && !rows.length) onEmpty(runUuid)
      })
      .catch((e) => alive && setError(String(e.message)))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [runUuid]) // eslint-disable-line react-hooks/exhaustive-deps -- onEmpty only reports the loaded run

  // When a specific baseline run is chosen, fetch its shots (by group_key) to compare against.
  useEffect(() => {
    if (!baselineRun) {
      setBaseShots(null)
      return undefined
    }
    let alive = true
    api
      .screenshots(baselineRun, true)
      .then((rows) => {
        if (!alive) return
        const m = {}
        for (const r of Array.isArray(rows) ? rows : []) if (r.group_key && !(r.group_key in m)) m[r.group_key] = r
        setBaseShots(m)
      })
      .catch(() => alive && setBaseShots({}))
    return () => {
      alive = false
    }
  }, [baselineRun])

  const baselineMeta = runs.find((r) => r.run_uuid === baselineRun)
  // Per-shot change verdict: against the chosen baseline run (exact sha at sensitivity 0, else pHash
  // Hamming tolerance) — or the backend previous-run flag when baseline = auto.
  function changeInfo(s) {
    if (baselineRun && baseShots) {
      const b = baseShots[s.group_key]
      if (!b) return { changed: false, first: true, label: tr('gal.ch.notInBaseline') }
      const exact = sensitivity === 0 || !s.phash || !b.phash
      const changed = exact ? s.sha256 !== b.sha256 : hamming(s.phash, b.phash) > sensitivity
      const when = baselineMeta ? fmtDateTime(baselineMeta.created_at) : '?'
      return { changed, first: false, label: tr(changed ? 'gal.ch.changed' : 'gal.ch.same', { when }) }
    }
    return {
      changed: !!s.changed,
      first: !s.changed_from_run,
      label: s.changed ? tr('gal.ch.changed', { when: fmtDateTime(s.changed_from_at) }) : tr(s.changed_from_run ? 'gal.ch.samePrevious' : 'gal.ch.first'),
    }
  }

  // Opening a screenshot lands in edit/annotate mode by default (the preview has a view/edit toggle to
  // switch back); the tile's own ⓘ/thumbnail all open the annotator ready to mark up. A hidden screen
  // has no served image (it'd open empty) → don't open until it's un-hidden via the eye.
  const openPreview = (s, editMode = true) => {
    if (s.hidden) return
    setAnnotate({ shot: s, edit: editMode })
  }
  const showOnly = useCallback((keys) => {
    setOnly(keys)
    setPage(0)
  }, [])
  // Browser/device presets present in this run's screenshots (for the filter dropdown), stable order.
  const deviceOptions = useMemo(() => {
    const present = new Set(shots.map(shotDevice))
    return ['desktop', 'firefox', 'safari', 'iphone', 'pixel'].filter((d) => present.has(d))
  }, [shots])
  const filtered = useMemo(
    () =>
      shots.filter((s) => {
        return (
          (showHidden || !s.hidden) &&
          (!onlyChanged || changeInfo(s).changed) &&
          (!annotatedOnly || s.has_annotation) &&
          (!only || only.has(s.group_key)) &&
          (!deviceFilter || shotDevice(s) === deviceFilter)
        )
      }),
    [shots, annos, showHidden, onlyChanged, annotatedOnly, only, deviceFilter, baselineRun, baseShots, sensitivity], // eslint-disable-line react-hooks/exhaustive-deps
  )
  // Collapse param-variants: group filtered shots by device + base URL (listed dimension
  // params stripped); each group shows ONE tile (the chosen variant, default the Standard/base, else first)
  // plus a switcher of its variants. With no dims / a single variant this is a no-op → today's flat grid.
  const collapsed = useMemo(() => collapseShots(filtered, dims, variantSel), [filtered, dims, variantSel])
  const pageCount = Math.max(1, Math.ceil(collapsed.length / pageSize))
  const paged = useMemo(() => collapsed.slice(page * pageSize, page * pageSize + pageSize), [collapsed, page, pageSize])

  if (loading)
    return (
      <p className="sqa-muted mb-0" aria-busy="true">
        {tr('gal.loading')}
      </p>
    )
  if (error)
    return (
      <div className="alert alert-warning mb-0" role="alert">
        {requestErrText(tr, error)}
      </div>
    )
  const missing = missingPictures(pictures, tr)
  if (!shots.length)
    return (
      <p className="sqa-muted mb-0">
        {[crawl ? tr('gal.noneCrawl', { test: tr('test.allpages') }) : tr(off ? 'gal.off' : 'gal.none'), missing].filter(Boolean).join(' ')}
      </p>
    )

  return (
    <div>
      <div className="d-flex flex-wrap gap-2 align-items-center mb-2 d-print-none">
        <div className="btn-group btn-group-sm" role="group" aria-label={tr('shot.view')}>
          <button
            className={'btn btn-outline-primary' + (view === 'mosaic' ? ' active' : '')}
            aria-pressed={view === 'mosaic'}
            onClick={() => setView('mosaic')}
          >
            {tr('gal.grid')}
          </button>
          <button className={'btn btn-outline-primary' + (view === 'graph' ? ' active' : '')} aria-pressed={view === 'graph'} onClick={() => setView('graph')}>
            {tr('gal.sitemap')}
          </button>
        </div>
        <div className="form-check form-switch mb-0" title={tr('gal.hideNotesHint')}>
          <input className="form-check-input" type="checkbox" id="hidenotes" checked={hideNotes} onChange={(e) => setHideNotes(e.target.checked)} />
          <label className="form-check-label small" htmlFor="hidenotes">
            {tr('gal.hideNotes')}
          </label>
        </div>
        <div className="form-check form-switch mb-0" title={tr('gal.showHiddenHint')}>
          <input
            className="form-check-input"
            type="checkbox"
            id="showhidden"
            checked={showHidden}
            onChange={(e) => {
              setShowHidden(e.target.checked)
              setPage(0)
            }}
          />
          <label className="form-check-label small" htmlFor="showhidden">
            {tr('gal.showHidden')}
          </label>
        </div>
        {deviceOptions.length > 1 && (
          <label className="small sqa-muted d-flex align-items-center gap-1 mb-0" title={tr('gal.deviceHint')}>
            {tr('gal.device')}
            <select
              className="form-select form-select-sm w-auto py-0"
              value={deviceFilter}
              onChange={(e) => {
                setDeviceFilter(e.target.value)
                setPage(0)
              }}
            >
              <option value="">{tr('gal.all')}</option>
              {deviceOptions.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
        )}
        {view === 'mosaic' && (
          <>
            <div className="btn-group btn-group-sm" role="group" aria-label={tr('gal.tile')} title={tr('gal.tile')}>
              {Object.keys(TILE).map((t) => (
                <button key={t} className={'btn btn-outline-secondary' + (tile === t ? ' active' : '')} aria-pressed={tile === t} onClick={() => setTile(t)}>
                  {t}
                </button>
              ))}
            </div>
            <div className="form-check form-switch mb-0">
              <input
                className="form-check-input"
                type="checkbox"
                id="onlychanged"
                checked={onlyChanged}
                onChange={(e) => {
                  setOnlyChanged(e.target.checked)
                  setPage(0)
                }}
              />
              <label className="form-check-label small" htmlFor="onlychanged">
                {tr('gal.onlyChanged')}
              </label>
            </div>
            <div className="form-check form-switch mb-0">
              <input
                className="form-check-input"
                type="checkbox"
                id="annotatedonly"
                checked={annotatedOnly}
                onChange={(e) => {
                  setAnnotatedOnly(e.target.checked)
                  setPage(0)
                }}
              />
              <label className="form-check-label small" htmlFor="annotatedonly">
                {tr('gal.withNotes')}
              </label>
            </div>
            <label className="small sqa-muted d-flex align-items-center gap-1 mb-0 mw-100" title={tr('gal.baselineHint')}>
              {tr('gal.baseline')}
              <select
                className="form-select form-select-sm w-auto py-0"
                style={{ minWidth: 0 }}
                value={baselineRun}
                onChange={(e) => {
                  setBaselineRun(e.target.value)
                  setPage(0)
                }}
              >
                <option value="">{tr('gal.previous')}</option>
                {runs
                  .filter((r) => r.run_uuid && r.run_uuid !== runUuid)
                  .map((r) => (
                    <option key={r.run_uuid} value={r.run_uuid}>
                      {fmtDateTime(r.created_at)} · {testLabel(r, tr)}
                    </option>
                  ))}
              </select>
            </label>
            {baselineRun && (
              <label className="small sqa-muted d-flex align-items-center gap-1 mb-0" title={tr('gal.toleranceHint')}>
                {tr('gal.tolerance', { n: sensitivity })}
                <input type="range" min="0" max="20" value={sensitivity} onChange={(e) => setSensitivity(Number(e.target.value))} style={{ width: 80 }} />
              </label>
            )}
          </>
        )}
      </div>

      {missing && <p className="small sqa-muted mb-2">{missing}</p>}
      <PluginSlot name="shots-bar" run={runUuid} shots={shots} onView={showOnly} />

      {view === 'graph' ? (
        <SitemapGraph shots={shots} annos={annos} showNotes={!hideNotes} onOpen={(s) => openPreview(s)} onAnnotate={(s) => openPreview(s, true)} />
      ) : collapsed.length === 0 ? (
        <div className="border rounded p-5 my-3 text-center sqa-muted fs-5 bg-light">{tr('gal.noMatch')}</div>
      ) : (
        <div
          className="sqa-shots"
          style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${TILE[tile]}px), 1fr))`, gap: 8, alignItems: 'start' }}
        >
          {paged.map(({ shot: s, variants, groupKey }, i) => {
            const ci = changeInfo(s)
            return (
              <div key={s.id} className="position-relative border rounded bg-white overflow-hidden">
                <div className="position-relative" style={{ maxHeight: TILE_MAXH[tile], overflow: 'hidden' }}>
                  <button
                    className="p-0 border-0 bg-transparent d-block w-100 position-relative"
                    style={{ cursor: s.hidden ? 'default' : 'zoom-in' }}
                    onClick={() => openPreview(s)}
                    title={s.hidden ? tr('gal.hiddenOpen') : s.page_url || ''}
                  >
                    <img
                      src={screenshotUrl(s.id, s.has_thumb, s.hidden)}
                      alt={s.page_url || tr('gal.shot')}
                      className="img-fluid"
                      loading="lazy"
                      style={{ opacity: s.hidden ? 0.5 : 1, display: 'block', width: '100%' }}
                    />
                    {!hideNotes && annos[s.group_key] && annos[s.group_key].markup && (
                      <MarkupOverlay items={annos[s.group_key].markup} width={s.width} height={s.height} markerId={'ah-' + s.id} />
                    )}
                  </button>
                  {s.width && s.height && TILE[tile] * (s.height / s.width) > TILE_MAXH[tile] && (
                    <div
                      className="position-absolute bottom-0 start-0 w-100"
                      style={{ height: 48, background: 'linear-gradient(transparent, var(--tb-surface))', pointerEvents: 'none' }}
                    />
                  )}
                </div>
                {/* On paper nothing opens, so the picture says itself what it shows. */}
                <p className="sqa-shot-name d-none d-print-block small text-break p-1 mb-0">
                  {[`${page * pageSize + i + 1}.`, s.page_url, deviceOptions.length > 1 && shotDevice(s)].filter(Boolean).join(' ')}
                </p>
                {variants && variants.length > 1 && (
                  // Language/param switcher: one tile per page; chips swap the shown variant.
                  <div className="d-flex flex-wrap gap-1 p-1 border-top bg-light small align-items-center">
                    <span className="sqa-muted me-1">
                      <i className="bi bi-translate" aria-hidden="true" />
                    </span>
                    {variants.map((v) => (
                      <button
                        key={v.value || 'std'}
                        type="button"
                        className={'badge border ' + (v.shot.id === s.id ? 'text-bg-primary' : 'text-bg-light')}
                        style={{ cursor: 'pointer' }}
                        title={v.shot.page_url || ''}
                        onClick={() => setVariantSel((m) => ({ ...m, [groupKey]: v.value }))}
                      >
                        {v.value === '' ? tr('gal.standard') : v.value}
                      </button>
                    ))}
                  </div>
                )}
                {!hideNotes && <PluginSlot name="shot-row" run={runUuid} group={s.group_key} />}
                {!hideNotes && annos[s.group_key] && annos[s.group_key].note_html && (
                  <div className="p-1 small border-top bg-light">
                    <div style={CLAMP4}>
                      <strong>{tr('gal.note')}: </strong>
                      <span dangerouslySetInnerHTML={{ __html: annos[s.group_key].note_html }} />
                    </div>
                  </div>
                )}
                {ci.changed && (
                  <span className="badge bg-danger position-absolute top-0 start-0 m-1 fw-bold" style={{ cursor: 'help' }} title={ci.label}>
                    !
                  </span>
                )}
                {!readOnly && (
                  <button
                    className={'btn btn-sm sqa-shot-btn position-absolute top-0 end-0 m-1 py-0 px-1 border ' + (s.has_annotation ? 'btn-primary' : 'btn-light')}
                    title={tr(s.hidden ? 'gal.hiddenEdit' : s.has_annotation ? 'gal.editNotes' : 'gal.addNotes')}
                    aria-label={tr(s.has_annotation ? 'gal.editNotes' : 'gal.addNotes')}
                    disabled={s.hidden}
                    onClick={() => openPreview(s, true)}
                  >
                    <i className="bi bi-pencil" aria-hidden="true" />
                  </button>
                )}
                <button
                  className="btn btn-sm sqa-shot-btn btn-light position-absolute end-0 py-0 px-1 border"
                  style={{ top: 32, marginRight: '.25rem' }}
                  title={tr('gal.info')}
                  aria-label={tr('gal.info')}
                  aria-expanded={info === s.id}
                  onClick={() => setInfo(info === s.id ? null : s.id)}
                >
                  <i className="bi bi-info-circle" aria-hidden="true" />
                </button>
                {!readOnly && (
                  <button
                    className={'btn btn-sm sqa-shot-btn position-absolute end-0 py-0 px-1 border ' + (s.hidden ? 'btn-warning' : 'btn-light')}
                    style={{ top: 64, marginRight: '.25rem' }}
                    title={tr(s.hidden ? 'gal.show' : 'gal.hide')}
                    aria-label={tr(s.hidden ? 'gal.show' : 'gal.hide')}
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleHideShot(s)
                    }}
                  >
                    <i className={'bi ' + (s.hidden ? 'bi-eye-slash' : 'bi-eye')} aria-hidden="true" />
                  </button>
                )}
                {info === s.id && (
                  <div
                    className="position-absolute start-0 top-0 p-2 small text-white"
                    style={{ background: 'rgba(0,0,0,0.85)', maxWidth: '82%', borderRadius: '.25rem', zIndex: 3, cursor: 'pointer' }}
                    onClick={() => setInfo(null)}
                    title={tr('gal.closeInfo')}
                  >
                    <div className="text-truncate" title={s.page_url}>
                      <strong>{tr('gal.i.url')}:</strong> {s.page_url || '—'}
                    </div>
                    <div>
                      <strong>{tr('gal.i.size')}:</strong> {s.width || '?'}×{s.height || '?'}
                    </div>
                    <div className="text-truncate">
                      <strong>{tr('gal.i.sha')}:</strong> {(s.sha256 || '').slice(0, 12) || '—'}
                    </div>
                    <div>
                      <strong>{tr('gal.i.captured')}:</strong> {s.created_at ? fmtDateTime(s.created_at) : '—'}
                    </div>
                    <div>
                      <strong>{tr('gal.i.change')}:</strong> {ci.label}
                    </div>
                    <div>
                      <strong>{tr('gal.i.annotated')}:</strong> {tr(s.has_annotation ? 'gal.yes' : 'gal.no')}
                      {s.hidden ? ' · ' + tr('gal.isHidden') : ''}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {view === 'mosaic' && collapsed.length > 0 && (
        <div className="d-flex align-items-center justify-content-between flex-wrap gap-2 mt-2">
          <div className="d-flex align-items-center gap-2 d-print-none">
            <span className="small sqa-muted">{tr('gal.perPage')}</span>
            <select
              className="form-select form-select-sm"
              style={{ width: 'auto' }}
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value))
                setPage(0)
              }}
              aria-label={tr('gal.perPage')}
            >
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
          <div className="d-flex align-items-center gap-2">
            <span className={'small sqa-muted' + (collapsed.length > pageSize ? '' : ' d-print-none')}>
              {tr('gal.range', { from: page * pageSize + 1, to: Math.min(collapsed.length, (page + 1) * pageSize), n: collapsed.length })}
            </span>
            <div className="btn-group btn-group-sm">
              <button className="btn btn-outline-secondary" disabled={page <= 0} onClick={() => setPage((p) => p - 1)}>
                ‹ {tr('gal.prev')}
              </button>
              <button className="btn btn-outline-secondary" disabled={page >= pageCount - 1} onClick={() => setPage((p) => p + 1)}>
                {tr('gal.next')} ›
              </button>
            </div>
          </div>
        </div>
      )}

      {annotate && (
        <AnnotateModal
          shot={annotate.shot}
          shots={filtered}
          annos={annos}
          runUuid={runUuid}
          initialEdit={annotate.edit}
          readOnly={readOnly}
          onClose={() => {
            setAnnotate(null)
            reload()
          }}
        />
      )}
    </div>
  )
}
