import { useEffect, useId, useState } from 'react'
import { useLang } from '../i18n.js'
import { PAIRING_PLUGIN_URL } from '../links.js'

// Closed before a domain is confirmed it stays closed in this browser.
const KEY = 'sqa.quick.overview'
const wasClosed = () => {
  try {
    return window.localStorage.getItem(KEY) === 'closed'
  } catch {
    return false
  }
}
const remember = (open) => {
  try {
    if (open) window.localStorage.removeItem(KEY)
    else window.localStorage.setItem(KEY, 'closed')
  } catch {
    /* works for this page only */
  }
}

// On top of the overview: the two ways to confirm the first domain. Once done only the head stays, a click opens it again.
export default function QuickStart({ done, onOpenDomains, onOpenPairing }) {
  const { t } = useLang()
  const [choice, setChoice] = useState(null) // opened or closed by hand
  const id = useId()
  useEffect(() => setChoice(null), [done])
  const open = choice ?? (!done && !wasClosed())
  const toggle = () => {
    setChoice(!open)
    if (!done) remember(!open)
  }
  return (
    <section className="sqa-card sqa-quick mb-3 d-print-none" aria-labelledby={id}>
      <h2 className="sqa-card-toggle">
        <button type="button" className="sqa-card-header w-100 border-0 text-start" aria-expanded={open} onClick={toggle}>
          {done && <i className="bi bi-check-circle-fill sqa-quick-ok" aria-hidden="true"></i>}
          <span id={id} className="sqa-card-title text-break">
            {t(done ? 'qs.name' : 'qs.title')}
            {done && <span className="visually-hidden"> ({t('qs.done')})</span>}
          </span>
          <i className={'bi ms-auto ' + (open ? 'bi-chevron-up' : 'bi-chevron-down')} aria-hidden="true"></i>
        </button>
      </h2>
      {open && (
        <div className="sqa-card-body">
          <p className="sqa-muted">{t('qs.lead')}</p>
          <div className="sqa-quick-ways">
            <div>
              <h3 className="h6">
                <i className="bi bi-file-earmark-text" aria-hidden="true"></i> {t('qs.file')}
              </h3>
              <p className="small sqa-muted">{t('qs.fileText')}</p>
              <div className="sqa-quick-actions">
                <button type="button" className="btn btn-primary" onClick={onOpenDomains}>
                  {t('qs.openDomains')}
                </button>
              </div>
            </div>
            <div>
              <h3 className="h6">
                <i className="bi bi-puzzle" aria-hidden="true"></i> {t('qs.plugin')}
              </h3>
              <p className="small sqa-muted">{t('qs.pluginText')}</p>
              <div className="sqa-quick-actions">
                <a className="btn btn-outline-primary" href={PAIRING_PLUGIN_URL} target="_blank" rel="noopener noreferrer">
                  {t('qs.github')} <i className="bi bi-box-arrow-up-right" aria-hidden="true"></i>
                </a>
                <button type="button" className="btn btn-outline-primary" onClick={onOpenPairing}>
                  {t('qs.code')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
