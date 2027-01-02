import { useEffect, useRef, useState } from 'react'
import { useLang } from '../i18n.js'
import { EUROPE } from '../europemap.js'
import { moved, MOST, onView, STEP, viewBox, whole, zoomed } from '../mapview.js'
import { useMedia } from '../usemedia.js'
import { WORLD } from '../worldmap.js'

const KEYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const DRAG = 4 // pixels: a shorter way is a click

const middle = ([a, b]) => ({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 })
const gap = ([a, b]) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)

// A map that can be zoomed: buttons, arrow keys with + and −, Ctrl and the mouse wheel, two fingers; the mouse drags it. One finger and the
// plain wheel still scroll the page. europe: map of Europe or of the world, onEurope(bool): the switch between both, without it there is none.
// focus: { lat, lon } the buttons zoom towards, so that it stays in sight.
// children({ map, k, zoom, tip }): what is on the map. k: how large the marks are, they keep their size on a phone and when zooming.
// tip(text): props of a mark that shows its name at once; named: value of data-zone of the mark that shows it now (keyboard).
export default function MapFrame({ europe, onEurope, className = '', label, onClick, named, focus, children }) {
  const { t } = useLang()
  const map = europe ? EUROPE : WORLD
  const phone = useMedia('(max-width: 575.98px)')
  const [view, setView] = useState({ map, ...whole(map.view) })
  const [tip, setTip] = useState(null)
  const [drag, setDrag] = useState(false)
  const box = useRef(null)
  const svg = useRef(null)
  const from = useRef(null) // where the mouse or the fingers were
  const wasDrag = useRef(false)
  const shown = view.map === map ? view : { map, ...whole(map.view) } // the other map starts as a whole
  const now = useRef(shown) // the newest section, drawn: the one on the screen
  const drawn = useRef(shown)
  useEffect(() => {
    now.current = drawn.current = shown
  })
  const show = (next) => {
    now.current = { map, ...next }
    setView(now.current)
    setTip(null)
  }
  const at = (e) => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.current.getScreenCTM().inverse())
    const [a, b] = [drawn.current, now.current]
    return [b.x + ((p.x - a.x) * a.z) / b.z, b.y + ((p.y - a.y) * a.z) / b.z]
  }
  const zoom = (factor, point) => show(zoomed(map.view, now.current, factor, point))
  const step = (factor) => {
    const point = focus && map.project(focus.lon, focus.lat)
    zoom(factor, point && onView(viewBox(map.view, now.current), point) ? point : undefined)
  }
  const move = (dx, dy) => show(moved(map.view, now.current, dx, dy))

  // React listens passively to the wheel and to touches, so these could not keep the page from scrolling.
  const act = useRef(null)
  useEffect(() => {
    act.current = {
      wheel(e) {
        if (!e.ctrlKey && !e.metaKey) return
        e.preventDefault()
        zoom(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) / 100), at(e))
      },
      touch(e) {
        if (e.touches.length !== 2) {
          from.current = null
          return
        }
        e.preventDefault()
        const two = [...e.touches]
        const [point, far] = [at(middle(two)), gap(two)]
        const start = from.current
        if (e.type === 'touchmove' && start?.far) {
          const [x, y] = start.point
          show(zoomed(map.view, moved(map.view, now.current, x - point[0], y - point[1]), far / start.far, start.point))
          start.far = far
        } else from.current = { point, far }
      },
    }
  })
  useEffect(() => {
    const el = svg.current
    const wheel = (e) => act.current.wheel(e)
    const touch = (e) => act.current.touch(e)
    el.addEventListener('wheel', wheel, { passive: false })
    for (const name of ['touchstart', 'touchmove', 'touchend']) el.addEventListener(name, touch, { passive: false })
    return () => {
      el.removeEventListener('wheel', wheel)
      for (const name of ['touchstart', 'touchmove', 'touchend']) el.removeEventListener(name, touch)
    }
  }, [])

  const showTip = (mark, text) => {
    const [a, b] = [mark.getBoundingClientRect(), box.current.getBoundingClientRect()]
    const [x, y] = [a.left + a.width / 2 - b.left, a.top - b.top]
    const side = x < b.width * 0.3 ? 'start' : x > b.width * 0.7 ? 'end' : 'middle'
    const below = y < 44
    setTip({ text, side, below, x, y: below ? a.bottom - b.top : y })
  }
  useEffect(() => {
    const mark = named && box.current.querySelector(`[data-zone="${CSS.escape(named)}"]`)
    if (mark) showTip(mark, mark.dataset.name)
    else setTip(null)
  }, [named, europe])
  const tipOf = (text) => ({
    'data-name': text,
    onPointerEnter: (e) => showTip(e.currentTarget, text),
    onPointerLeave: (e) => e.pointerType === 'mouse' && setTip(null), // after a tap it stays until the next one
  })

  const pointer = {
    onPointerDown(e) {
      wasDrag.current = false
      if (e.pointerType === 'mouse' && e.button === 0 && shown.z > 1) from.current = { mouse: [e.clientX, e.clientY], point: at(e) }
    },
    onPointerMove(e) {
      const start = from.current
      if (!start?.mouse) return
      if (!wasDrag.current && Math.hypot(e.clientX - start.mouse[0], e.clientY - start.mouse[1]) < DRAG) return
      if (!wasDrag.current) e.currentTarget.setPointerCapture(e.pointerId)
      wasDrag.current = true
      setDrag(true)
      const [x, y] = at(e)
      move(start.point[0] - x, start.point[1] - y)
    },
    onPointerUp() {
      from.current = null
      setDrag(false)
    },
    onPointerCancel() {
      from.current = null
      setDrag(false)
    },
    onClickCapture(e) {
      if (wasDrag.current) e.stopPropagation()
      wasDrag.current = false
    },
  }
  const onKeyDown = (e) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return
    const way = KEYS[e.key]
    if (way && shown.z > 1) move((way[0] * map.view[2]) / shown.z / 6, (way[1] * map.view[3]) / shown.z / 6)
    else if (e.key === '+') step(STEP)
    else if (e.key === '-') step(1 / STEP)
    else return
    e.preventDefault()
  }
  const button = (key, icon, off, onPress) => (
    <button type="button" className="btn btn-outline-secondary btn-sm" aria-label={t(key)} title={t(key)} disabled={off} onClick={onPress}>
      <i className={'bi bi-' + icon} aria-hidden="true" />
    </button>
  )
  return (
    <div className="sqa-mapframe">
      <div className="sqa-mapframe-bar d-print-none">
        {onEurope && (
          <div className="btn-group" role="group" aria-label={t('trig.mapView')}>
            {[true, false].map((v) => (
              <button
                key={String(v)}
                type="button"
                className={'btn btn-sm ' + (europe === v ? 'btn-primary' : 'btn-outline-secondary')}
                aria-pressed={europe === v}
                onClick={() => onEurope(v)}
              >
                {t(v ? 'trig.mapEurope' : 'trig.mapWorld')}
              </button>
            ))}
          </div>
        )}
        <div className="btn-group ms-auto" role="group" aria-label={t('map.zoom')}>
          {button('map.in', 'plus-lg', shown.z >= MOST, () => step(STEP))}
          {button('map.out', 'dash-lg', shown.z <= 1, () => step(1 / STEP))}
          {button('map.all', 'arrows-fullscreen', shown.z <= 1, () => show(whole(map.view)))}
        </div>
      </div>
      <div
        className={'sqa-mapframe-box' + (europe ? ' sqa-mapframe-box--europe' : '')}
        ref={box}
        role="group"
        tabIndex={0}
        aria-label={t('map.keys')}
        onKeyDown={onKeyDown}
      >
        <svg
          ref={svg}
          className={`sqa-map ${className}${europe ? ' sqa-map--europe' : ''}${shown.z > 1 ? ' sqa-map--near' : ''}${drag ? ' sqa-map--drag' : ''}`}
          viewBox={viewBox(map.view, shown).join(' ')}
          role="img"
          aria-label={label}
          onClick={onClick && ((e) => onClick(map.unproject(...at(e))))}
          {...pointer}
        >
          {children({ map, zoom: shown.z, k: (phone ? 1.8 : 1) / shown.z, tip: tipOf })}
        </svg>
        {tip && (
          <span
            className={`sqa-map-tip sqa-map-tip--${tip.side}${tip.below ? ' sqa-map-tip--below' : ''}`}
            style={{ left: tip.x, top: tip.y }}
            aria-hidden="true"
          >
            {tip.text}
          </span>
        )}
      </div>
    </div>
  )
}
