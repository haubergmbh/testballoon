import { useLayoutEffect, useRef } from 'react'
import { useLang } from '../i18n.js'
import { scalePosition } from '../rating.js'

// Building blocks of a result page, the same in every section: traffic light, verdict, up to three
// part values with a scale, findings with an explanation. They only draw; the section decides states and texts.
const ICONS = {
  ok: 'bi-check-circle-fill',
  warn: 'bi-exclamation-triangle-fill',
  down: 'bi-x-circle-fill',
  unknown: 'bi-question-circle-fill',
  info: 'bi-info-circle-fill',
}
const known = (state) => (Object.hasOwn(ICONS, state) ? state : 'unknown')

// Colour, icon and text, so the state never depends on the colour alone. compact: icon with an accessible name.
export function Light({ state, label, compact = false }) {
  const { t } = useLang()
  const s = known(state)
  const text = label || t('light.' + s)
  if (compact) {
    return (
      <span className={`sqa-light sqa-light--${s} sqa-light--compact`} title={text}>
        <i className={`bi ${ICONS[s]}`} role="img" aria-label={text}></i>
      </span>
    )
  }
  return (
    <span className={`sqa-light sqa-light--${s}`}>
      <i className={`bi ${ICONS[s]}`} aria-hidden="true"></i>
      {text}
    </span>
  )
}

// The same at a glance, for the last run and the tiles of the overview: a large icon with its word.
export function BigLight({ state }) {
  const { t } = useLang()
  const s = known(state)
  return (
    <span className={`sqa-biglight sqa-light--${s}`} data-state={s}>
      <i className={`bi ${ICONS[s]}`} aria-hidden="true"></i>
      {t('light.' + s)}
    </span>
  )
}

// A connection in the settings. works: checked, not only stored; failed: the last check went wrong.
export function ConnectionLight({ works, failed = false }) {
  const { t } = useLang()
  return <Light state={works ? 'ok' : failed ? 'down' : 'unknown'} label={t(works ? 'conn.ok' : failed ? 'conn.failed' : 'conn.unchecked')} />
}

export function Block({ title, hint, part, children }) {
  return (
    <section className="sqa-card mb-3" data-part={part}>
      <div className="sqa-card-header">
        <h2 className="h6 sqa-muted small mb-0">{title}</h2>
        {hint && <span className="small sqa-muted">{hint}</span>}
      </div>
      <div className="sqa-card-body">{children}</div>
    </section>
  )
}

export function Verdict({ state, title, children }) {
  const { t } = useLang()
  const s = known(state)
  return (
    <div className={`sqa-verdict sqa-light--${s} mb-3`} data-state={s}>
      <i className={`bi ${ICONS[s]}`} role="img" aria-label={t('light.' + s)}></i>
      <div>
        <h2 className={children ? 'h5 mb-1' : 'h5 mb-0'}>{title}</h2>
        {children && <div className="sqa-verdict-text">{children}</div>}
      </div>
    </div>
  )
}

// position: percent from the left (rating.js, areatile.js).
export function ScaleTrack({ position }) {
  return (
    <span className="sqa-scale-track" aria-hidden="true">
      <span></span>
      <span></span>
      <span></span>
      {position != null && <i style={{ left: `${position}%` }}></i>}
    </span>
  )
}

// Right is always good, also when a lower value is better.
export function Scale({ value, limit, format }) {
  const { t } = useLang()
  const higher = limit.good > limit.poor
  return (
    <div className="sqa-scale">
      <ScaleTrack position={value == null ? null : scalePosition(value, limit)} />
      <div className="d-flex justify-content-between small sqa-muted">
        <span>{t(higher ? 'res.below' : 'res.above', { n: format(limit.poor) })}</span>
        <span>{t(higher ? 'res.from' : 'res.upTo', { n: format(limit.good) })}</span>
      </div>
    </div>
  )
}

// A part with onOpen leads from its number to the single checks or findings behind it.
export function PartCards({ parts }) {
  const { t } = useLang()
  return (
    <div className="sqa-parts">
      {parts.map((p) => (
        <div key={p.key} className="sqa-part">
          <div className="d-flex flex-wrap justify-content-between align-items-center gap-1">
            <span className="fw-semibold">{p.label}</span>
            {p.state && <Light state={p.state} />}
          </div>
          <div className="sqa-part-value">
            {p.value} {p.unit && <small className="sqa-muted">{p.unit}</small>}
          </div>
          <p className="small sqa-muted mb-0">{p.hint}</p>
          {p.note && <p className="small mb-0">{p.note}</p>}
          {p.onOpen && (
            <div>
              <button type="button" className="sqa-text-btn" aria-label={t('chk.showOf', { part: p.label })} onClick={p.onOpen}>
                {t('chk.show')}
              </button>
            </div>
          )}
          {p.limit && <Scale value={p.raw} limit={p.limit} format={p.format || String} />}
        </div>
      ))}
    </div>
  )
}

// rows: [label, text] pairs; empty ones are left out. printing: paper has nothing to click, so the item opens for the print.
export function FindingItem({ state, title, rows, open = false, printing = false, action }) {
  const box = useRef(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!printing || el.open) return undefined
    el.open = true
    return () => {
      el.open = false
    }
  }, [printing])
  return (
    <details ref={box} className="sqa-finding" open={open}>
      <summary>
        <Light state={state} />
        <span className="fw-semibold flex-grow-1">{title}</span>
        <i className="bi bi-chevron-down sqa-muted" aria-hidden="true"></i>
      </summary>
      <div className="sqa-finding-body">
        <dl className="mb-0">
          {rows
            .filter(([, v]) => v)
            .map(([label, v]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{v}</dd>
              </div>
            ))}
        </dl>
        {action}
      </div>
    </details>
  )
}
