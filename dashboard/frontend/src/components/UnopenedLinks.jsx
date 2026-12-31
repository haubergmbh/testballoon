import { useLang } from '../i18n.js'
import { unopenedLinks } from '../checks.js'

// Links that led to no page the run could check. The addresses are text, not links: some of them are broken.
export default function UnopenedLinks({ run }) {
  const { t } = useLang()
  const left = unopenedLinks(run, t)
  if (!left) return null
  return (
    <details className="small mb-3" data-part="unopened">
      <summary>
        {t(left.total === 1 ? 'chk.unopened1' : 'chk.unopened', { n: left.total })} ({left.label})
      </summary>
      <ul className="mb-0 mt-2">
        {left.list.map((l) => (
          <li key={l.url} className="text-break">
            {l.url} <span className="sqa-muted">· {l.why}</span>
          </li>
        ))}
        {left.rest > 0 && <li className="sqa-muted">{t('chk.unopenedRest', { n: left.rest })}</li>}
      </ul>
    </details>
  )
}
