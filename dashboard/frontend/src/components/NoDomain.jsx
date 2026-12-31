import { useLang } from '../i18n.js'

// The one note of a section while no domain is proven. onOpen: null = the account may not confirm one.
export default function NoDomain({ text, onOpen }) {
  const { t } = useLang()
  return (
    <div className="sqa-card sqa-nodomain mb-3 d-print-none">
      <i className="bi bi-info-circle" aria-hidden="true"></i>
      <span>
        {text}
        {!onOpen && ' ' + t('qs.askAdmin')}
      </span>
      {onOpen && (
        <button type="button" className="btn btn-sm btn-primary" onClick={onOpen}>
          {t('qs.openDomains')}
        </button>
      )}
    </div>
  )
}
