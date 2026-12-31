import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, screenshotUrl } from '../api.js'
import { diffImages } from './imagediff.js'
import HoverZoom from './HoverZoom.jsx'
import MarkupOverlay from './MarkupOverlay.jsx'
import AnnotateModal from './AnnotateModal.jsx'
import { PluginSlot } from './PluginView.jsx'
import { useLang } from '../i18n.js'

// Cross-run visual compare, a card of the comparison page; nothing without screenshots.
// Baseline = the first run; `preferred` is the first "other". labels = letter per run. Four modes: side-by-side, slider (clip), onion-skin (opacity), and a client-side pixel-diff
// (pixelmatch) with per-page mask rectangles persisted locally. Runs/pairing come from the server
// (grouped by page URL); the diff runs entirely in the browser on the same-origin images.

const MODES = ['side', 'slider', 'onion', 'diff']
const STATUS_BADGE = { common: 'text-bg-secondary', new: 'text-bg-success', removed: 'text-bg-danger', partial: 'text-bg-warning' }

function masksKey(groupKey) {
  return 'sqa-masks:' + groupKey
}
function loadMasks(groupKey) {
  try {
    return JSON.parse(localStorage.getItem(masksKey(groupKey)) || '[]')
  } catch {
    return []
  }
}
function saveMasks(groupKey, masks) {
  try {
    localStorage.setItem(masksKey(groupKey), JSON.stringify(masks))
  } catch {
    /* ignore quota / disabled storage */
  }
}

export default function ScreenshotCompare({ runUuids, labels = {}, preferred, includeHidden, readOnly = false }) {
  const { t } = useLang()
  const uuids = useMemo(() => (runUuids || []).filter(Boolean), [runUuids])
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const [selKey, setSelKey] = useState(null)
  const [otherUuid, setOtherUuid] = useState(null)
  const [mode, setMode] = useState('side')
  const [overlay, setOverlay] = useState(50) // slider position / onion opacity, 0–100
  const [diff, setDiff] = useState(null)
  const [diffBusy, setDiffBusy] = useState(false)
  const [masks, setMasks] = useState([])
  const [drag, setDrag] = useState(null)
  const [hover, setHover] = useState(null) // shared loupe position for the synchronized side-by-side zoom
  const [zoom, setZoom] = useState(3) // loupe magnification
  const [fullscreen, setFullscreen] = useState(false)
  const [showNotesC, setShowNotesC] = useState(true) // overlay each run's saved notes on the compare
  const [annosByRun, setAnnosByRun] = useState({})
  const [editShot, setEditShot] = useState(null) // { shot, runUuid } → open the full editor for one side
  const diffBoxRef = useRef(null)

  useEffect(() => {
    if (uuids.length < 2) {
      setData(null)
      return undefined
    }
    let alive = true
    setLoading(true)
    setError(null)
    api
      .compareScreenshots(uuids, 'page', includeHidden)
      .then((d) => {
        if (!alive) return
        setData(d)
        setOtherUuid(uuids.includes(preferred) ? preferred : uuids[1])
        const first = (d.groups || []).find((g) => g.shots && g.shots.filter(Boolean).length >= 2) || (d.groups || [])[0]
        setSelKey(first ? first.group_key : null)
      })
      .catch((e) => alive && setError(String(e.message)))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [uuids, preferred, includeHidden])

  // Each run's saved annotations (per group_key) — overlaid on the compare so you see the notes made
  // in that specific run. Reusable so we can refresh after editing a side.
  const loadAnnos = useCallback(() => {
    Promise.all(
      uuids.map((u) =>
        api
          .annotations(u)
          .then((m) => [u, m && typeof m === 'object' ? m : {}])
          .catch(() => [u, {}]),
      ),
    ).then((pairs) => setAnnosByRun(Object.fromEntries(pairs)))
  }, [uuids])
  useEffect(() => {
    loadAnnos()
  }, [loadAnnos])

  const groups = (data && data.groups) || []
  const order = (data && data.runs) || uuids
  const baseIdx = 0
  const otherIdx = Math.max(1, order.indexOf(otherUuid))
  const group = groups.find((g) => g.group_key === selKey) || null
  const baseShot = group && group.shots[baseIdx]
  const otherShot = group && group.shots[otherIdx]
  const baseAnno = showNotesC && annosByRun[order[baseIdx]] ? annosByRun[order[baseIdx]][selKey] : null
  const otherAnno = showNotesC && annosByRun[order[otherIdx]] ? annosByRun[order[otherIdx]][selKey] : null
  const baseUrl = baseShot ? screenshotUrl(baseShot.id) : null
  const otherUrl = otherShot ? screenshotUrl(otherShot.id) : null

  // A side's header: label + edit pencil (opens the full editor for that run's shot) + what plugins add.
  const sideHead = (label, shot, runU) => (
    <div className="d-flex align-items-center flex-wrap gap-1 mb-1">
      <span className="small sqa-muted">{label}</span>
      {shot && (
        <button
          className="btn btn-sm btn-outline-secondary py-0 px-1"
          title={t('shot.edit')}
          aria-label={t('shot.edit') + ' — ' + label}
          onClick={() => setEditShot({ shot, runUuid: runU })}
        >
          <i className="bi bi-pencil" aria-hidden="true" />
        </button>
      )}
      {shot && <PluginSlot name="shot-row" run={runU} group={shot.group_key || selKey} />}
    </div>
  )

  // Load this page's persisted masks whenever the selected page changes.
  useEffect(() => {
    setMasks(selKey ? loadMasks(selKey) : [])
    setDiff(null)
  }, [selKey, otherUuid, mode])

  // Compute the pixel-diff when both shots exist and we're in diff mode (re-runs on mask change).
  useEffect(() => {
    if (mode !== 'diff' || !baseUrl || !otherUrl) {
      setDiff(null)
      return undefined
    }
    let alive = true
    setDiffBusy(true)
    diffImages(baseUrl, otherUrl, masks)
      .then((r) => alive && setDiff(r))
      .catch(() => alive && setDiff(null))
      .finally(() => alive && setDiffBusy(false))
    return () => {
      alive = false
    }
  }, [mode, baseUrl, otherUrl, masks])

  // Esc closes the fullscreen compare.
  useEffect(() => {
    if (!fullscreen) return undefined
    const onKey = (e) => e.key === 'Escape' && setFullscreen(false)
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [fullscreen])

  if (error)
    return (
      <div className="alert alert-warning mb-0" role="alert">
        {t('shot.failed')}
      </div>
    )
  if (loading || !groups.length) return null
  const letter = (uuid) => labels[uuid] || ''
  // A run without any screenshot says nothing about its pages (some tests only take them on failure).
  const noShots = [baseIdx, otherIdx].filter((i) => !groups.some((g) => g.shots[i])).map((i) => letter(order[i]))
  const baseName = t('shot.run', { x: letter(order[baseIdx]) })
  const otherName = t('shot.run', { x: letter(order[otherIdx]) })

  // --- mask drag (natural pixel coords via the rendered→natural scale of the diff image) ---
  function pointerPos(e) {
    const box = diffBoxRef.current
    if (!box || !diff) return null
    const rect = box.getBoundingClientRect()
    const scale = diff.width / rect.width
    return { x: (e.clientX - rect.left) * scale, y: (e.clientY - rect.top) * scale }
  }
  function onDown(e) {
    const p = pointerPos(e)
    if (p) setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })
  }
  function onMove(e) {
    if (!drag) return
    const p = pointerPos(e)
    if (p) setDrag((d) => ({ ...d, x1: p.x, y1: p.y }))
  }
  function onUp() {
    if (!drag) return
    const m = {
      x: Math.min(drag.x0, drag.x1),
      y: Math.min(drag.y0, drag.y1),
      w: Math.abs(drag.x1 - drag.x0),
      h: Math.abs(drag.y1 - drag.y0),
    }
    setDrag(null)
    if (m.w > 4 && m.h > 4) {
      const next = [...masks, m]
      setMasks(next)
      saveMasks(selKey, next)
    }
  }
  function clearMasks() {
    setMasks([])
    saveMasks(selKey, [])
  }

  const rectStyle = (m) => ({
    position: 'absolute',
    left: `${(m.x / diff.width) * 100}%`,
    top: `${(m.y / diff.height) * 100}%`,
    width: `${(m.w / diff.width) * 100}%`,
    height: `${(m.h / diff.height) * 100}%`,
    border: '2px solid #2f6fed',
    background: 'rgba(47,111,237,0.15)',
    pointerEvents: 'none',
  })

  // The compare pane, reused inline and in the fullscreen modal.
  const compareView = () => {
    if (!group) return <p className="sqa-muted">{t('shot.pick')}</p>
    if (!baseUrl || !otherUrl) {
      return <div className="alert alert-info mb-0">{t('shot.onlyOne', { run: baseUrl ? baseName : otherName })}</div>
    }
    if (mode === 'side') {
      // Synchronized loupe: hovering either image magnifies the SAME spot on both.
      return (
        <div className="row g-2">
          <div className="col-6">
            {sideHead(baseName, baseShot, order[baseIdx])}
            <div className="position-relative">
              <HoverZoom src={baseUrl} alt={baseName} zoom={zoom} pos={hover} onMove={setHover} onLeave={() => setHover(null)} />
              {baseAnno && baseAnno.markup && <MarkupOverlay items={baseAnno.markup} width={baseShot.width} height={baseShot.height} markerId={'ahcb'} />}
            </div>
            {baseAnno && baseAnno.note_html && (
              <div className="small border rounded p-1 mt-1 bg-light" dangerouslySetInnerHTML={{ __html: baseAnno.note_html }} />
            )}
          </div>
          <div className="col-6">
            {sideHead(otherName, otherShot, order[otherIdx])}
            <div className="position-relative">
              <HoverZoom src={otherUrl} alt={otherName} zoom={zoom} pos={hover} onMove={setHover} onLeave={() => setHover(null)} />
              {otherAnno && otherAnno.markup && <MarkupOverlay items={otherAnno.markup} width={otherShot.width} height={otherShot.height} markerId={'ahco'} />}
            </div>
            {otherAnno && otherAnno.note_html && (
              <div className="small border rounded p-1 mt-1 bg-light" dangerouslySetInnerHTML={{ __html: otherAnno.note_html }} />
            )}
          </div>
        </div>
      )
    }
    if (mode === 'slider') {
      // The reveal line follows the cursor across the image (mouse-controlled).
      return (
        <div
          className="position-relative border rounded overflow-hidden bg-white"
          style={{ cursor: 'col-resize', touchAction: 'none' }}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setOverlay(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)))
          }}
        >
          <img src={baseUrl} alt={baseName} className="img-fluid d-block w-100" draggable={false} />
          {baseAnno && baseAnno.markup && <MarkupOverlay items={baseAnno.markup} width={baseShot.width} height={baseShot.height} markerId="ahsb" />}
          <img
            src={otherUrl}
            alt={otherName}
            className="position-absolute top-0 start-0 w-100"
            style={{ clipPath: `inset(0 ${100 - overlay}% 0 0)` }}
            draggable={false}
          />
          {otherAnno && otherAnno.markup && (
            <MarkupOverlay
              items={otherAnno.markup}
              width={otherShot.width}
              height={otherShot.height}
              markerId="ahso"
              style={{ clipPath: `inset(0 ${100 - overlay}% 0 0)` }}
            />
          )}
          <div className="position-absolute top-0 bg-primary" style={{ left: `${overlay}%`, width: 2, height: '100%' }} />
        </div>
      )
    }
    if (mode === 'onion') {
      return (
        <div className="position-relative border rounded overflow-hidden bg-white">
          <img src={baseUrl} alt={baseName} className="img-fluid d-block w-100" />
          {baseAnno && baseAnno.markup && <MarkupOverlay items={baseAnno.markup} width={baseShot.width} height={baseShot.height} markerId="ahob" />}
          <img src={otherUrl} alt={otherName} className="position-absolute top-0 start-0 w-100" style={{ opacity: overlay / 100 }} />
          {otherAnno && otherAnno.markup && (
            <MarkupOverlay items={otherAnno.markup} width={otherShot.width} height={otherShot.height} markerId="ahoo" style={{ opacity: overlay / 100 }} />
          )}
        </div>
      )
    }
    // Pixel-diff (with drag-to-mask).
    return (
      <div>
        <div className="d-flex align-items-center gap-2 mb-2 small">
          {diffBusy ? (
            <span className="sqa-muted">{t('shot.computing')}</span>
          ) : diff ? (
            <span>
              <strong>{((diff.mismatch / diff.total) * 100).toFixed(2)}%</strong> {t('shot.changed')}
            </span>
          ) : (
            <span className="sqa-muted">{t('shot.noDiff')}</span>
          )}
          <span className="sqa-muted">· {t('shot.maskHint')}</span>
          {masks.length > 0 && (
            <button className="btn btn-sm btn-outline-secondary py-0" onClick={clearMasks}>
              {t('shot.clearMasks', { n: masks.length })}
            </button>
          )}
        </div>
        {diff && (
          <div
            ref={diffBoxRef}
            className="position-relative border rounded overflow-hidden bg-white"
            style={{ cursor: 'crosshair', userSelect: 'none' }}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerLeave={onUp}
          >
            <img src={diff.url} alt={t('shot.mode.diff')} className="img-fluid d-block w-100" draggable={false} />
            {masks.map((m, i) => (
              <div key={i} style={rectStyle(m)} />
            ))}
            {drag && (
              <div
                style={rectStyle({
                  x: Math.min(drag.x0, drag.x1),
                  y: Math.min(drag.y0, drag.y1),
                  w: Math.abs(drag.x1 - drag.x0),
                  h: Math.abs(drag.y1 - drag.y0),
                })}
              />
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <section className="sqa-card" data-part="shots">
      <div className="sqa-card-header">
        <h2 className="h6 sqa-muted text-uppercase small mb-0">{t('shot.title')}</h2>
      </div>
      <div className="sqa-card-body">
        <div className="d-flex flex-wrap gap-2 align-items-center mb-2 d-print-none">
          {order.length > 2 && (
            <select
              className="form-select form-select-sm w-auto"
              aria-label={t('shot.other')}
              value={otherUuid || ''}
              onChange={(e) => setOtherUuid(e.target.value)}
            >
              {order.slice(1).map((u) => (
                <option key={u} value={u}>
                  {t('cmp.pair', { a: letter(order[0]), b: letter(u) })}
                </option>
              ))}
            </select>
          )}
          {noShots.length === 0 && (
            <>
              <div className="btn-group btn-group-sm flex-wrap" role="group" aria-label={t('shot.view')}>
                {MODES.map((m) => (
                  <button key={m} className={'btn btn-outline-primary' + (mode === m ? ' active' : '')} aria-pressed={mode === m} onClick={() => setMode(m)}>
                    {t('shot.mode.' + m)}
                  </button>
                ))}
              </div>
              {(mode === 'slider' || mode === 'onion') && (
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={overlay}
                  onChange={(e) => setOverlay(Number(e.target.value))}
                  style={{ width: 160 }}
                  aria-label={t('shot.mode.' + mode)}
                />
              )}
              {mode === 'side' && (
                <label className="small sqa-muted d-flex align-items-center gap-1 mb-0">
                  {t('shot.zoom')}
                  <input type="range" min="2" max="6" step="1" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} style={{ width: 90 }} />
                  {zoom}×
                </label>
              )}
              <div className="form-check form-switch mb-0 ms-auto">
                <input className="form-check-input" type="checkbox" id="cmp-notes" checked={!showNotesC} onChange={(e) => setShowNotesC(!e.target.checked)} />
                <label className="form-check-label small" htmlFor="cmp-notes">
                  {t('shot.hideNotes')}
                </label>
              </div>
              {mode !== 'side' && baseShot && (
                <button
                  className="btn btn-sm btn-outline-secondary"
                  title={t('shot.edit')}
                  onClick={() => setEditShot({ shot: baseShot, runUuid: order[baseIdx] })}
                >
                  <i className="bi bi-pencil" aria-hidden="true" /> {baseName}
                </button>
              )}
              {mode !== 'side' && otherShot && (
                <button
                  className="btn btn-sm btn-outline-secondary"
                  title={t('shot.edit')}
                  onClick={() => setEditShot({ shot: otherShot, runUuid: order[otherIdx] })}
                >
                  <i className="bi bi-pencil" aria-hidden="true" /> {otherName}
                </button>
              )}
              <button className="btn btn-sm btn-outline-secondary" onClick={() => setFullscreen(true)} title={t('shot.full')}>
                <i className="bi bi-arrows-fullscreen" aria-hidden="true" /> {t('shot.full')}
              </button>
            </>
          )}
        </div>

        {noShots.length > 0 ? (
          <p className="sqa-muted mb-0">{t('shot.none', { runs: noShots.join(', ') })}</p>
        ) : (
          <div className="row g-3">
            <div className="col-md-3">
              <div className="list-group small" style={{ maxHeight: 460, overflowY: 'auto' }}>
                {groups.map((g) => (
                  <button
                    key={g.group_key}
                    className={'list-group-item list-group-item-action' + (g.group_key === selKey ? ' active' : '')}
                    aria-current={g.group_key === selKey || undefined}
                    onClick={() => setSelKey(g.group_key)}
                    title={g.page_url}
                  >
                    <span className={'badge me-1 ' + (STATUS_BADGE[g.status] || 'text-bg-secondary')}>{t('shot.st.' + g.status)}</span>
                    <span className="text-truncate d-inline-block align-bottom" style={{ maxWidth: '85%' }}>
                      {g.page_url || g.group_key}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="col-md-9">
              {group && (
                <p className="small mb-2 d-none d-print-block" style={{ overflowWrap: 'anywhere' }}>
                  {group.page_url || group.group_key} · {t('cmp.pair', { a: letter(order[baseIdx]), b: letter(order[otherIdx]) })} · {t('shot.mode.' + mode)}
                </p>
              )}
              {compareView()}
            </div>
          </div>
        )}

        {fullscreen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('shot.title')}
            className="position-fixed top-0 start-0 w-100 h-100 d-flex flex-column"
            style={{ background: 'rgba(0,0,0,0.85)', zIndex: 1090 }}
          >
            <div className="d-flex align-items-center gap-2 p-2 text-white small">
              <span className="text-truncate flex-grow-1" title={group ? group.page_url || group.group_key : ''}>
                {group ? group.page_url || group.group_key : ''}
              </span>
              <div className="btn-group btn-group-sm" role="group" aria-label={t('shot.view')}>
                {MODES.map((m) => (
                  <button key={m} className={'btn btn-outline-light' + (mode === m ? ' active' : '')} aria-pressed={mode === m} onClick={() => setMode(m)}>
                    {t('shot.mode.' + m)}
                  </button>
                ))}
              </div>
              <button className="btn btn-sm btn-light" onClick={() => setFullscreen(false)}>
                {t('nav.close')}
              </button>
            </div>
            <div className="flex-grow-1 overflow-auto p-3">
              <div className="bg-white rounded p-2">{compareView()}</div>
            </div>
          </div>
        )}

        {editShot && (
          <AnnotateModal
            shot={editShot.shot}
            runUuid={editShot.runUuid}
            initialEdit
            readOnly={readOnly}
            onClose={() => {
              setEditShot(null)
              loadAnnos()
            }}
          />
        )}
      </div>
    </section>
  )
}
