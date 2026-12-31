import { useEffect } from 'react'
import { useLang } from '../i18n.js'

// Opens the (rebranded) trace viewer INSIDE the dashboard via a same-origin iframe, styled to match the
// fullscreen screenshot-compare view (ScreenshotCompare): a dark full-screen overlay with a top navigation
// bar (title left; actions right) and a white rounded body. The viewer's service worker runs fine in a
// same-origin iframe. Esc / Close dismiss; "Open in new tab" is kept. Apache-2.0 attribution sits in the
// top bar (the viewer is Playwright's, rebranded — see brand/NOTICE).
export default function TraceModal({ open, href, label, onClose }) {
  const { t } = useLang()
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
    }
  }, [open, onClose])

  if (!open) return null
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${t('trace.title')} · ${label}`}
      className="position-fixed top-0 start-0 w-100 h-100 d-flex flex-column"
      style={{ background: 'rgba(0,0,0,0.85)', zIndex: 1090 }}
    >
      <div className="d-flex align-items-center gap-2 p-2 text-white small bg-black">
        <span className="text-truncate flex-grow-1" title={label}>
          {t('trace.title')} · {label}
        </span>
        <span className="d-none d-lg-inline text-white-50" style={{ fontSize: '0.72rem' }}>
          {t('trace.credit')}
        </span>
        <a className="btn btn-sm btn-outline-light" href={href} target="_blank" rel="noopener">
          {t('trace.newTab')}
        </a>
        <button className="btn btn-sm btn-light" onClick={onClose}>
          {t('trace.close')}
        </button>
      </div>
      <div className="flex-grow-1 d-flex p-3" style={{ minHeight: 0 }}>
        <iframe title={t('trace.frame')} src={href} className="bg-white rounded" style={{ width: '100%', height: '100%', border: 0 }} />
      </div>
    </div>
  )
}
