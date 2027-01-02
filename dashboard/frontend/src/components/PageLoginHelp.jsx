import { useLang } from '../i18n.js'

// How a stored account lets the tests open pages behind a sign-in.
export default function PageLoginHelp() {
  const { t } = useLang()
  return (
    <details className="mb-3">
      <summary>{t('pages.howto')}</summary>
      <ol className="mt-2 mb-2">
        {[1, 2, 3, 4].map((n) => (
          <li key={n}>{t('pages.step' + n)}</li>
        ))}
      </ol>
      <p className="small sqa-muted mb-0">{t('pages.loginWhere')}</p>
    </details>
  )
}
