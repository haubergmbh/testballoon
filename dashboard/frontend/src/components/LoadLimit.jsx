import { useLang } from '../i18n.js'
import { accessLink } from '../links.js'

// How big one load test in our engine may be, and where to ask for more. Nothing while the server does not say.
export default function LoadLimit({ choice }) {
  const { t, lang } = useLang()
  if (!choice.max_minutes) return null
  return (
    <p className="small sqa-muted mb-2">
      {t('trig.loadLimit', { users: choice.max_users, minutes: choice.max_minutes })}{' '}
      <a href={accessLink(lang)} target="_blank" rel="noopener noreferrer">
        {t('trig.loadMore')}
      </a>
    </p>
  )
}
