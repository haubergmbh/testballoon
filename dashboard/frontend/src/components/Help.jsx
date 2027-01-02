import { useId, useRef } from 'react'
import { useLang } from '../i18n.js'

const GAP = 6
const EDGE = 8

// Question mark next to a field or setting: opens a small bubble with the explanation. label: name of
// the field, text: the finished text. Must not stand inside the <label>. What everybody has to read before acting (costs,
// limits, warnings) stays visible on the page and never moves in here. icon: of Bootstrap Icons, for facts instead of help.
// children: words on the button instead of the symbol.
export default function Help({ label, text, icon = 'question-circle', children }) {
  const { t } = useLang()
  const id = useId()
  const button = useRef(null)
  const bubble = useRef(null)

  // Below the button, or above it in the lower half of the window; never past the edge.
  const place = (e) => {
    if (e.newState !== 'open') return
    const at = button.current.getBoundingClientRect()
    const style = bubble.current.style
    const above = at.top > window.innerHeight / 2
    const width = Math.min(320, window.innerWidth - 2 * EDGE)
    style.width = width + 'px'
    style.left = Math.max(EDGE, Math.min(at.left - 24, window.innerWidth - width - EDGE)) + 'px'
    style.top = above ? 'auto' : at.bottom + GAP + 'px'
    style.bottom = above ? window.innerHeight - at.top + GAP + 'px' : 'auto'
  }
  // The bubble does not move with the page, so scrolling closes it.
  const onToggle = (e) => {
    if (e.newState !== 'open') return
    const box = bubble.current
    box.focus({ preventScroll: true }) // read out, Escape brings the focus back to the button
    const stop = new AbortController()
    const close = (ev) => {
      if (!box.contains(ev.target)) box.hidePopover()
    }
    window.addEventListener('scroll', close, { capture: true, signal: stop.signal })
    window.addEventListener('resize', () => box.hidePopover(), { signal: stop.signal })
    box.addEventListener('toggle', () => stop.abort(), { once: true })
  }
  // Escape closes only the bubble, not the dialog around it.
  const onKeyDown = (e) => {
    if (e.key === 'Escape' && bubble.current.matches(':popover-open')) e.stopPropagation()
  }

  return (
    <span className="sqa-help" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        className={children ? 'sqa-text-btn' : undefined}
        aria-label={children ? undefined : t('help.open')}
        aria-describedby={id + '-label'}
      >
        {children || <i className={'bi bi-' + icon} aria-hidden="true" />}
      </button>
      <span
        ref={bubble}
        id={id}
        popover="auto"
        role="dialog"
        tabIndex={-1}
        className="sqa-help-text"
        aria-label={t('help.open')}
        aria-describedby={`${id}-label ${id}-text`}
        onBeforeToggle={place}
        onToggle={onToggle}
      >
        <strong id={id + '-label'}>{label}</strong>
        <span id={id + '-text'}>{text}</span>
      </span>
    </span>
  )
}

// Label of a field with its help. Without htmlFor it is the heading of a group of fields; id is for aria-labelledby.
export function FieldLabel({ htmlFor, id, help, className = '', children }) {
  const Tag = htmlFor ? 'label' : 'span'
  return (
    <div className="sqa-field-label">
      <Tag htmlFor={htmlFor} id={id} className={('form-label ' + className).trim()}>
        {children}
      </Tag>
      {help && <Help label={children} text={help} />}
    </div>
  )
}
