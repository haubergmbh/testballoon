import { createContext, useContext, useId, useState } from 'react'
import { useLang } from '../i18n.js'
import { cardWords } from '../settingsearch.js'

const InGroup = createContext(false)

// A group of the general settings: its cards stand as rows in one box. Plugins add theirs to a group.
export function SettingsGroup({ title, children }) {
  const id = useId()
  return (
    <section className="sqa-setgroup" aria-labelledby={id}>
      <h2 id={id} className="h6 mb-2">
        {title}
      </h2>
      <div className="sqa-setlist">
        <InGroup.Provider value={true}>{children}</InGroup.Provider>
      </div>
    </section>
  )
}

// One card of a settings page: opens and closes, the status stays visible in the head. The content is built when first
// opened and only hidden afterwards, so nothing typed is lost. hint: one line that says what the card is for. words: card of the texts words.*, for the search.
export default function SettingsCard({ id, title, hint, status, words, defaultOpen = false, children }) {
  const [open, setOpen] = useState(defaultOpen)
  const [seen, setSeen] = useState(defaultOpen)
  const titleId = useId()
  const Heading = useContext(InGroup) ? 'h3' : 'h2'
  const { t } = useLang()
  const state = status === 'none' ? t('set.none') : status
  return (
    <section id={id} className="sqa-card mb-3" style={{ maxWidth: 720 }} aria-labelledby={titleId} data-search={words && cardWords(words)}>
      <Heading className="sqa-card-toggle">
        <button
          type="button"
          className="sqa-card-header w-100 border-0 text-start"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setSeen(true)
          }}
        >
          <span className="sqa-card-name">
            <span id={titleId} className="sqa-card-title">
              {title}
            </span>
            {hint && <span className="sqa-card-hint">{hint}</span>}
          </span>
          {state && <span className="sqa-card-state">{state}</span>}
          <i className={'bi ' + (open ? 'bi-chevron-up' : 'bi-chevron-down')} aria-hidden="true"></i>
        </button>
      </Heading>
      {seen && (
        <div className="sqa-card-body" hidden={!open}>
          {children}
        </div>
      )}
    </section>
  )
}
