import { useId, useState } from 'react'
import { cardWords } from '../settingsearch.js'

// One card of a settings page: opens and closes, the status stays visible in the head. The content is built when first
// opened and only hidden afterwards, so nothing typed is lost. words: card of the texts words.*, for the search.
export default function SettingsCard({ id, title, status, words, defaultOpen = false, children }) {
  const [open, setOpen] = useState(defaultOpen)
  const [seen, setSeen] = useState(defaultOpen)
  const titleId = useId()
  return (
    <section id={id} className="sqa-card mb-3" style={{ maxWidth: 720 }} aria-labelledby={titleId} data-search={words && cardWords(words)}>
      <h2 className="sqa-card-toggle">
        <button
          type="button"
          className="sqa-card-header w-100 border-0 text-start"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setSeen(true)
          }}
        >
          <span id={titleId} className="sqa-card-title">
            {title}
          </span>
          {status && <span className="ms-auto">{status}</span>}
          <i className={'bi ' + (open ? 'bi-chevron-up' : 'bi-chevron-down')} aria-hidden="true"></i>
        </button>
      </h2>
      {seen && (
        <div className="sqa-card-body" hidden={!open}>
          {children}
        </div>
      )}
    </section>
  )
}
