import { useEffect, useRef, useState } from 'react'
import { api, screenshotUrl } from '../api.js'
import MarkupOverlay, { renderMarkupItem } from './MarkupOverlay.jsx'
import { PluginSlot } from './PluginView.jsx'
import { useLang } from '../i18n.js'

// Per-page review editor. Vector markup (brush / arrow / rect / text / icon) over an SVG
// overlay + a rich-text note, stored in this dashboard per (run, page). The overlay's viewBox is the
// screenshot's NATURAL width×height (same aspect as the image) → no distortion, and sizes/coords match the
// read-only thumbnail overlay exactly. `select` moves/deletes individual items; icon/text size adjustable.

const TOOLS = ['view', 'select', 'pencil', 'arrow', 'rect', 'text', 'icon']
// Bootstrap-Icons glyph per tool (flat, monochrome), shown instead of the text label.
const TOOL_ICON = {
  view: 'bi-eye',
  select: 'bi-arrows-move',
  pencil: 'bi-pencil',
  arrow: 'bi-arrow-up-right',
  rect: 'bi-square',
  text: 'bi-fonts',
  icon: 'bi-emoji-smile',
}
const COLORS = ['#e02424', '#2f6fed', '#0e9f6e', '#ff8a00', '#111827']
const ICONS = ['📍', '⚠️', '✔️', '❌', '➡️', '⭐']
const clamp01 = (v) => Math.min(1, Math.max(0, v))

export default function AnnotateModal({ shot: startShot, shots = null, annos = {}, runUuid, onClose, initialEdit = false, readOnly = false }) {
  const { t: tr } = useLang()
  // The filmstrip navigates the run's screenshots without leaving the editor. `strip` is the ordered list
  // (falls back to just the opened shot); `cur` is the index being edited; `shot` is the current one.
  const strip = shots && shots.length ? shots : [startShot]
  const [cur, setCur] = useState(() => {
    const i = strip.findIndex((s) => s.id === startShot.id)
    return i >= 0 ? i : 0
  })
  const shot = strip[cur] || startShot
  const W = shot.width || 1000
  const H = shot.height || 1000
  const [edit, setEdit] = useState(!!initialEdit && !readOnly)
  const [hideNotes, setHideNotes] = useState(false)
  const [items, setItems] = useState([])
  const [tool, setTool] = useState('view')
  const [color, setColor] = useState(COLORS[0])
  const [icon, setIcon] = useState(ICONS[0])
  const [size, setSize] = useState(Math.round(W * 0.045))
  const [selected, setSelected] = useState(null)
  const [draft, setDraft] = useState(null)
  const [mv, setMv] = useState(null)
  const [history, setHistory] = useState([]) // undo stack of prior `items` states (add/move/delete/clear)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [zoom, setZoom] = useState(1) // screenshot zoom in the full-screen editor (1 = fit width)
  // Filmstrip: open by default (can be collapsed to save space); only the visible thumbnail window
  // renders, so scrolling the row lazily loads further thumbnails. `winStart` = first visible thumbnail.
  const [stripOpen, setStripOpen] = useState(true)
  const [winStart, setWinStart] = useState(0)
  const svgRef = useRef(null)
  const noteRef = useRef(null)
  const dragPushed = useRef(false)
  const scrollRef = useRef(null) // the zoomable/scrollable screenshot viewport
  const pan = useRef(null) // drag-to-pan state (view mode)
  const STRIP_VISIBLE = 11 // thumbnails shown per window

  // Lock the background page's scroll while the full-screen editor is open (avoids double scrollbars).
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [])

  // Close guard: unsaved note/markup edits.
  const requestClose = () => {
    if (dirty && !window.confirm(tr('ann.askClose'))) return
    onClose()
  }

  const snapshot = (snap) => setHistory((h) => [...h.slice(-49), snap])
  const undo = () => {
    if (!history.length) return
    setItems(history[history.length - 1])
    setHistory(history.slice(0, -1))
    setSelected(null)
    setDirty(true)
    setSaved(false)
  }

  useEffect(() => {
    let alive = true
    // Reset the per-shot editor state first, so navigating to an un-annotated page never keeps the
    // previous page's markup/note while the fetch resolves (or when it has no annotation at all).
    setItems([])
    setHistory([])
    setSelected(null)
    setDraft(null)
    setDirty(false)
    setSaved(false)
    setZoom(1)
    if (noteRef.current) noteRef.current.innerHTML = ''
    api
      .annotation(runUuid, shot.group_key)
      .then((a) => {
        if (!alive || !a) return
        setItems(Array.isArray(a.markup) ? a.markup : [])
        if (noteRef.current) noteRef.current.innerHTML = a.note_html || ''
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [runUuid, shot.group_key])

  // Navigate the editor to another screenshot (filmstrip prev/next or thumbnail click). Guard unsaved edits.
  const goTo = (idx) => {
    const n = Math.min(strip.length - 1, Math.max(0, idx))
    if (n === cur) return
    if (dirty && !window.confirm(tr('ann.askLeave'))) return
    setCur(n)
  }

  // Keep the current shot inside the visible thumbnail window when it moves (or the strip opens).
  useEffect(() => {
    if (!stripOpen) return
    setWinStart((ws) => {
      if (cur < ws) return cur
      if (cur > ws + STRIP_VISIBLE - 1) return cur - STRIP_VISIBLE + 1
      return ws
    })
  }, [cur, stripOpen])

  const dirtyNow = () => {
    setDirty(true)
    setSaved(false)
  }
  const add = (item) => {
    snapshot(items)
    setItems((s) => [...s, item])
    dirtyNow()
  }
  const removeSelected = () => {
    if (selected == null) return
    if (!window.confirm(tr('ann.askDelete'))) return
    snapshot(items)
    setItems((s) => s.filter((_, i) => i !== selected))
    setSelected(null)
    dirtyNow()
  }

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !saving) requestClose()
      const ae = document.activeElement
      const inNote = ae === noteRef.current
      const inField = inNote || (ae && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ae.tagName))
      if ((e.key === 'Delete' || e.key === 'Backspace') && tool === 'select' && selected != null && !inField) {
        e.preventDefault()
        removeSelected()
      }
      // Arrow keys walk the filmstrip (unless typing in a field/note or mid-drag).
      if (!inField && !mv && !draft && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault()
        goTo(cur + (e.key === 'ArrowRight' ? 1 : -1))
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, saving, selected, tool, cur, dirty, mv, draft]) // eslint-disable-line react-hooks/exhaustive-deps

  function rel(e) {
    const r = svgRef.current.getBoundingClientRect()
    return { x: clamp01((e.clientX - r.left) / r.width), y: clamp01((e.clientY - r.top) / r.height) }
  }
  function shifted(it, dx, dy) {
    if (it.type === 'brush') return { ...it, pts: it.pts.map(([x, y]) => [clamp01(x + dx), clamp01(y + dy)]) }
    if (it.type === 'arrow') return { ...it, x1: clamp01(it.x1 + dx), y1: clamp01(it.y1 + dy), x2: clamp01(it.x2 + dx), y2: clamp01(it.y2 + dy) }
    return { ...it, x: clamp01(it.x + dx), y: clamp01(it.y + dy) }
  }

  function onDown(e) {
    if (!edit || tool === 'view') return
    const p = rel(e)
    if (tool === 'select') {
      setSelected(null)
      return
    }
    if (tool === 'pencil') setDraft({ type: 'brush', color, pts: [[p.x, p.y]] })
    else if (tool === 'arrow') setDraft({ type: 'arrow', color, x1: p.x, y1: p.y, x2: p.x, y2: p.y })
    else if (tool === 'rect') setDraft({ type: 'rect', color, x: p.x, y: p.y, w: 0, h: 0 })
    else if (tool === 'text') {
      const t = window.prompt(tr('ann.askText'))
      if (t) add({ type: 'text', color, x: p.x, y: p.y, text: t.slice(0, 120), size })
    } else if (tool === 'icon') add({ type: 'icon', x: p.x, y: p.y, icon, size })
  }
  function itemDown(e, i) {
    if (tool !== 'select') return
    e.stopPropagation()
    setSelected(i)
    setMv({ start: rel(e), snapshot: items[i], itemsBefore: items })
    dragPushed.current = false
  }
  function onMove(e) {
    if (mv && selected != null) {
      if (!dragPushed.current) {
        snapshot(mv.itemsBefore)
        dragPushed.current = true
      } // one undo entry per drag
      const p = rel(e)
      setItems((s) => s.map((it, i) => (i === selected ? shifted(mv.snapshot, p.x - mv.start.x, p.y - mv.start.y) : it)))
      dirtyNow()
      return
    }
    if (!draft) return
    const p = rel(e)
    if (draft.type === 'brush') setDraft((d) => ({ ...d, pts: [...d.pts, [p.x, p.y]] }))
    else if (draft.type === 'arrow') setDraft((d) => ({ ...d, x2: p.x, y2: p.y }))
    else if (draft.type === 'rect') setDraft((d) => ({ ...d, w: p.x - d.x, h: p.y - d.y }))
  }
  function onUp() {
    if (mv) {
      setMv(null)
      return
    }
    if (!draft) return
    const d = draft
    setDraft(null)
    const big =
      d.type === 'brush'
        ? d.pts.length > 1
        : d.type === 'rect'
          ? Math.abs(d.w) > 0.004 && Math.abs(d.h) > 0.004
          : Math.abs(d.x2 - d.x1) > 0.004 || Math.abs(d.y2 - d.y1) > 0.004
    if (big) add(d)
  }

  // Drag-to-pan the zoomed screenshot in view mode (hold the left button and drag). Active whenever the
  // SVG isn't capturing pointer events (view mode / not editing), so it never fights markup drawing.
  const canPan = !edit || tool === 'view'
  function panDown(e) {
    if (!canPan) return
    const el = scrollRef.current
    if (!el) return
    pan.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop }
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      /* older browsers */
    }
  }
  function panMove(e) {
    if (!pan.current) return
    const el = scrollRef.current
    el.scrollLeft = pan.current.sl - (e.clientX - pan.current.x)
    el.scrollTop = pan.current.st - (e.clientY - pan.current.y)
  }
  function panUp() {
    pan.current = null
  }

  function changeSize(v) {
    setSize(v)
    const it = selected != null ? items[selected] : null
    if (it && (it.type === 'icon' || it.type === 'text')) {
      setItems((s) => s.map((x, i) => (i === selected ? { ...x, size: v } : x)))
      dirtyNow()
    }
  }
  function save() {
    setSaving(true)
    const html = noteRef.current ? noteRef.current.innerHTML : ''
    api
      .saveAnnotation(runUuid, shot.group_key, html, items)
      .then(() => {
        setDirty(false)
        setSaved(true)
      })
      .catch(() => {})
      .finally(() => setSaving(false))
  }

  // Force tag-based markup (<b>/<i>/<ul>) instead of inline CSS → clean, PDF-export-safe HTML.
  const exec = (cmd) => {
    try {
      document.execCommand('styleWithCSS', false, false)
    } catch {
      /* ignore */
    }
    document.execCommand(cmd, false, null)
  }
  const selType = selected != null && items[selected] ? items[selected].type : null
  const showSize = tool === 'icon' || tool === 'text' || (tool === 'select' && (selType === 'icon' || selType === 'text'))
  const showColor = tool !== 'view' && tool !== 'select' && tool !== 'icon'
  const opts = { interactive: edit && tool === 'select', onItemDown: itemDown }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={shot.page_url || tr('gal.note')}
      className="position-fixed top-0 start-0 w-100 h-100 d-flex flex-column"
      style={{ background: 'rgba(0,0,0,0.85)', zIndex: 1095 }}
    >
      <div className="d-flex align-items-center gap-2 p-2 text-white small flex-wrap">
        {!readOnly && (
          <div className="form-check form-switch mb-0">
            <input
              className="form-check-input"
              type="checkbox"
              id="pm-edit"
              checked={edit}
              onChange={(e) => {
                setEdit(e.target.checked)
                setTool('view')
                setSelected(null)
              }}
            />
            <label className="form-check-label" htmlFor="pm-edit">
              {tr('ann.edit')}
            </label>
          </div>
        )}
        <div className="form-check form-switch mb-0">
          <input className="form-check-input" type="checkbox" id="pm-hide" checked={hideNotes} onChange={(e) => setHideNotes(e.target.checked)} />
          <label className="form-check-label" htmlFor="pm-hide">
            {tr('gal.hideNotes')}
          </label>
        </div>
        {edit && (
          <>
            <div className="btn-group btn-group-sm">
              {TOOLS.map((t) => (
                <button
                  key={t}
                  className={'btn btn-outline-light' + (tool === t ? ' active' : '')}
                  title={tr('ann.tool.' + t)}
                  aria-label={tr('ann.tool.' + t)}
                  aria-pressed={tool === t}
                  onClick={() => {
                    setTool(t)
                    setSelected(null)
                  }}
                >
                  <i className={'bi ' + (TOOL_ICON[t] || '')} aria-hidden="true" />
                </button>
              ))}
            </div>
            {tool === 'icon' && (
              <div className="btn-group btn-group-sm">
                {ICONS.map((ic) => (
                  <button key={ic} className={'btn btn-outline-light' + (icon === ic ? ' active' : '')} aria-pressed={icon === ic} onClick={() => setIcon(ic)}>
                    {ic}
                  </button>
                ))}
              </div>
            )}
            {showColor && (
              <div className="d-flex gap-1">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    onClick={() => setColor(c)}
                    title={tr('ann.color', { c })}
                    aria-label={tr('ann.color', { c })}
                    style={{ width: 20, height: 20, background: c, border: color === c ? '2px solid #fff' : '2px solid transparent', borderRadius: 4 }}
                  />
                ))}
              </div>
            )}
            {showSize && (
              <label className="d-flex align-items-center gap-1 mb-0">
                {tr('ann.size')}
                <input
                  type="range"
                  min="8"
                  max={Math.round(W * 0.15)}
                  step="2"
                  value={size}
                  onChange={(e) => changeSize(Number(e.target.value))}
                  style={{ width: 90 }}
                />
              </label>
            )}
            {tool === 'select' && selected != null && (
              <button className="btn btn-sm btn-outline-danger" onClick={removeSelected}>
                {tr('ann.delete')}
              </button>
            )}
            <button className="btn btn-sm btn-outline-light" onClick={undo} disabled={!history.length}>
              {tr('ann.undo')}
            </button>
            <button
              className="btn btn-sm btn-outline-light"
              onClick={() => {
                if (!window.confirm(tr('ann.askClear'))) return
                snapshot(items)
                setItems([])
                setSelected(null)
                dirtyNow()
              }}
              disabled={!items.length}
            >
              {tr('ann.clear')}
            </button>
            <button className="btn btn-sm btn-success" onClick={save} disabled={saving}>
              {saving ? tr('ann.saving') : tr('ann.save') + (dirty ? '*' : '')}
            </button>
            {saved && !dirty && <span className="text-success fw-semibold">✓ {tr('ann.saved')}</span>}
          </>
        )}
        <button className="btn btn-sm btn-light ms-auto" onClick={requestClose}>
          {tr('ann.close')}
        </button>
      </div>

      <div className="flex-grow-1 overflow-auto d-flex flex-column flex-lg-row gap-2 p-2">
        <div
          className="flex-grow-1 bg-white rounded d-flex flex-column overflow-hidden"
          style={{ minWidth: 0, alignSelf: 'flex-start', maxWidth: '100%', maxHeight: 'calc(100vh - 80px)' }}
        >
          <div className="d-flex align-items-center gap-2 px-2 py-1 border-bottom bg-light">
            <span className="small sqa-muted text-truncate" title={shot.page_url}>
              {shot.page_url}
            </span>
            <div className="ms-auto btn-group btn-group-sm" role="group" title={tr('shot.zoom')}>
              <button
                className="btn btn-outline-secondary py-0 px-2"
                title={tr('gal.zoomOut')}
                aria-label={tr('gal.zoomOut')}
                onClick={() => setZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)))}
                disabled={zoom <= 0.25}
              >
                <i className="bi bi-zoom-out" aria-hidden="true" />
              </button>
              <button className="btn btn-outline-secondary py-0 px-2" onClick={() => setZoom(1)} title={tr('ann.fitWidth')}>
                {Math.round(zoom * 100)}%
              </button>
              <button
                className="btn btn-outline-secondary py-0 px-2"
                title={tr('gal.zoomIn')}
                aria-label={tr('gal.zoomIn')}
                onClick={() => setZoom((z) => Math.min(5, +(z + 0.25).toFixed(2)))}
                disabled={zoom >= 5}
              >
                <i className="bi bi-zoom-in" aria-hidden="true" />
              </button>
            </div>
          </div>
          <div
            ref={scrollRef}
            role="region"
            aria-label={shot.page_url || tr('ann.tool.view')}
            tabIndex={0}
            className="p-2 overflow-auto flex-grow-1"
            style={{ minHeight: 0, minWidth: 0, cursor: canPan && zoom > 1 ? (pan.current ? 'grabbing' : 'grab') : 'default' }}
            onPointerDown={panDown}
            onPointerMove={panMove}
            onPointerUp={panUp}
            onPointerLeave={panUp}
          >
            <div className="position-relative mx-auto" style={{ width: `${zoom * 100}%`, maxWidth: zoom <= 1 ? '100%' : 'none' }}>
              <img src={screenshotUrl(shot.id)} alt={shot.page_url} className="d-block" style={{ width: '100%', display: 'block' }} draggable={false} />
              <svg
                ref={svgRef}
                viewBox={`0 0 ${W} ${H}`}
                preserveAspectRatio="none"
                className="position-absolute top-0 start-0 w-100 h-100"
                style={{
                  pointerEvents: edit && tool !== 'view' ? 'auto' : 'none',
                  cursor: !edit || tool === 'view' ? 'default' : tool === 'select' ? 'move' : 'crosshair',
                  touchAction: 'none',
                  userSelect: 'none',
                }}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerLeave={onUp}
              >
                <defs>
                  <marker id="ahm" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                    <path d="M0,0 L6,3 L0,6 Z" fill="context-stroke" />
                  </marker>
                </defs>
                {!hideNotes && items.map((it, i) => renderMarkupItem(it, i, W, H, { ...opts, selected: selected === i }))}
                {!hideNotes && draft && renderMarkupItem(draft, 'draft', W, H)}
              </svg>
            </div>
          </div>
        </div>

        {(edit || !hideNotes) && (
          <div
            className="bg-white rounded p-2 d-flex flex-column sqa-note-panel sticky-lg-top"
            style={{
              flex: '0 0 auto',
              maxWidth: '100%',
              alignSelf: 'flex-start',
              top: 0,
              height: '45vh',
              minHeight: 240,
              maxHeight: 'calc(100vh - 80px)',
              resize: 'both',
              overflow: 'hidden',
            }}
          >
            <div className="d-flex align-items-center justify-content-between mb-1">
              <span className="small sqa-muted text-uppercase">{tr('gal.note')}</span>
              {edit && (
                <div className="btn-group btn-group-sm">
                  <button
                    className="btn btn-outline-secondary py-0"
                    title={tr('ann.bold')}
                    aria-label={tr('ann.bold')}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => exec('bold')}
                  >
                    <i className="bi bi-type-bold" aria-hidden="true" />
                  </button>
                  <button
                    className="btn btn-outline-secondary py-0"
                    title={tr('ann.italic')}
                    aria-label={tr('ann.italic')}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => exec('italic')}
                  >
                    <i className="bi bi-type-italic" aria-hidden="true" />
                  </button>
                  <button
                    className="btn btn-outline-secondary py-0"
                    title={tr('ann.list')}
                    aria-label={tr('ann.list')}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => exec('insertUnorderedList')}
                  >
                    <i className="bi bi-list-ul" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
            <div
              ref={noteRef}
              role="textbox"
              aria-multiline="true"
              aria-readonly={!edit}
              tabIndex={0}
              contentEditable={edit}
              suppressContentEditableWarning
              aria-label={tr('gal.note')}
              onInput={dirtyNow}
              className="form-control flex-grow-1"
              style={{ minHeight: 0, overflow: 'auto', background: edit ? 'var(--tb-surface)' : 'var(--tb-paper)' }}
            />
            <div className="small sqa-muted mt-1">{tr(edit ? 'ann.hintEdit' : 'ann.hintView')}</div>
            <PluginSlot name="shot-detail" run={runUuid} group={shot.group_key} edit={edit} />
          </div>
        )}
      </div>

      {strip.length > 1 && (
        <div
          className="d-flex align-items-center gap-2 px-2 py-1 text-white small"
          style={{ background: 'rgba(0,0,0,0.55)', borderTop: '1px solid rgba(255,255,255,0.15)' }}
        >
          <button
            className="btn btn-sm btn-outline-light py-0"
            title={tr('ann.prevShot') + ' (←)'}
            aria-label={tr('ann.prevShot')}
            onClick={() => goTo(cur - 1)}
            disabled={cur <= 0}
          >
            <i className="bi bi-chevron-left" aria-hidden="true" />
          </button>
          <button
            className={'btn btn-sm py-0 ' + (stripOpen ? 'btn-light' : 'btn-outline-light')}
            title={tr('ann.stripHint')}
            aria-expanded={stripOpen}
            onClick={() => setStripOpen((o) => !o)}
          >
            <i className="bi bi-film" aria-hidden="true" /> {tr('ann.strip')}
          </button>
          {stripOpen && (
            <>
              <button
                className="btn btn-sm btn-outline-light py-0"
                title={tr('ann.earlier')}
                aria-label={tr('ann.earlier')}
                onClick={() => setWinStart((ws) => Math.max(0, ws - STRIP_VISIBLE))}
                disabled={winStart <= 0}
              >
                <i className="bi bi-chevron-left" aria-hidden="true" />
              </button>
              <div className="d-flex align-items-center gap-1 flex-grow-1 justify-content-center overflow-hidden">
                {strip.slice(winStart, winStart + STRIP_VISIBLE).map((s, k) => {
                  const idx = winStart + k
                  // Overlay the on-screen markup: live `items` for the open screen, saved markup otherwise.
                  const mk = idx === cur ? items : (annos[s.group_key] && annos[s.group_key].markup) || []
                  return (
                    <button
                      key={s.id}
                      onClick={() => goTo(idx)}
                      title={s.page_url || ''}
                      aria-label={s.page_url || String(idx + 1)}
                      aria-current={idx === cur || undefined}
                      className="p-0 bg-transparent"
                      style={{
                        border: idx === cur ? '2px solid #2f6fed' : s.has_annotation ? '2px solid #0e9f6e' : '2px solid transparent',
                        borderRadius: 3,
                        lineHeight: 0,
                        flex: '0 0 auto',
                      }}
                    >
                      <span className="position-relative d-inline-block" style={{ lineHeight: 0 }}>
                        <img
                          src={screenshotUrl(s.id, s.has_thumb)}
                          alt=""
                          loading="lazy"
                          style={{
                            height: 66,
                            width: 'auto',
                            maxWidth: 135,
                            objectFit: 'cover',
                            objectPosition: 'top',
                            display: 'block',
                            opacity: idx === cur ? 1 : 0.7,
                            borderRadius: 2,
                          }}
                        />
                        {!hideNotes && mk.length > 0 && <MarkupOverlay items={mk} width={s.width} height={s.height} markerId={'fs-' + s.id} />}
                      </span>
                    </button>
                  )
                })}
              </div>
              <button
                className="btn btn-sm btn-outline-light py-0"
                title={tr('ann.later')}
                aria-label={tr('ann.later')}
                onClick={() => setWinStart((ws) => Math.min(Math.max(0, strip.length - STRIP_VISIBLE), ws + STRIP_VISIBLE))}
                disabled={winStart + STRIP_VISIBLE >= strip.length}
              >
                <i className="bi bi-chevron-right" aria-hidden="true" />
              </button>
            </>
          )}
          <span className="text-light ms-auto text-nowrap">
            {cur + 1} / {strip.length}
          </span>
          <button
            className="btn btn-sm btn-outline-light py-0"
            title={tr('ann.nextShot') + ' (→)'}
            aria-label={tr('ann.nextShot')}
            onClick={() => goTo(cur + 1)}
            disabled={cur >= strip.length - 1}
          >
            <i className="bi bi-chevron-right" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  )
}
