import { useEffect, useState } from 'react'
import { useLang } from '../i18n.js'

// Address and content of the proof file of one domain, with a copy button.
export default function ProofText({ domain, file, token }) {
  const { t } = useLang()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  // Without clipboard access the text can still be selected by hand.
  const copy = () =>
    navigator.clipboard?.writeText(token).then(
      () => setCopied(true),
      () => {},
    )
  return (
    <div className="small">
      <div className="text-break sqa-muted">
        https://{domain}/{file}
      </div>
      <div className="d-flex flex-wrap align-items-center gap-2">
        <code className="text-break">{token}</code>
        <button type="button" className="btn btn-sm btn-outline-secondary py-0" aria-label={t('dom.copyFor', { domain })} onClick={copy}>
          <span aria-live="polite">{t(copied ? 'dom.copied' : 'dom.copy')}</span>
        </button>
      </div>
    </div>
  )
}
