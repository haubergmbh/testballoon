import { useEffect, useRef, useState } from 'react'
import { useLang } from '../i18n.js'
import { matches } from '../settingsearch.js'

// Search field above the general settings: hides every card that does not match. It works on the page itself, because
// plugins render their own cards.
export default function SettingsSearch({ children }) {
  const { t } = useLang()
  const [query, setQuery] = useState('')
  const [none, setNone] = useState(false)
  const box = useRef(null)

  useEffect(() => {
    const filter = () => {
      let found = 0
      for (const card of box.current.querySelectorAll('.sqa-card')) {
        if (card.parentElement.closest('.sqa-card')) continue
        const head = card.querySelector('.sqa-card-header')
        card.hidden = !matches(query, `${head ? head.textContent : ''} ${card.dataset.search || ''}`)
        if (!card.hidden) found += 1
      }
      for (const group of box.current.querySelectorAll('.sqa-setgroup')) group.hidden = ![...group.querySelectorAll('.sqa-card')].some((card) => !card.hidden)
      setNone(found === 0)
    }
    filter()
    const later = new MutationObserver(filter) // cards that appear once their data is there
    later.observe(box.current, { childList: true, subtree: true })
    return () => later.disconnect()
  }, [query])

  return (
    <>
      <div className="sqa-settings">
        <h2 className="h4 mb-3">{t('rs.section')}</h2>
        <input
          type="search"
          className="form-control mb-3"
          value={query}
          autoComplete="off"
          aria-label={t('rs.search')}
          placeholder={t('rs.searchHint')}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div role="status">{none && <p className="sqa-muted">{t('rs.searchNone')}</p>}</div>
      </div>
      <div ref={box} className="sqa-settings">
        {children}
      </div>
    </>
  )
}
