import { resultsUrl } from '../api.js'
import { useLang } from '../i18n.js'
import SettingsCard from './SettingsCard.jsx'

// General settings: all results in one file for other programs. Also for sessions that may only look.
export default function ResultsDownload() {
  const { t } = useLang()
  return (
    <SettingsCard title={t('dl.title')} words="download" hint={t('set.hint.download')}>
      <p>{t('dl.intro')}</p>
      <p className="small sqa-muted">{t('dl.without')}</p>
      <a className="btn btn-primary btn-sm" href={resultsUrl} download>
        <i className="bi bi-download me-1" aria-hidden="true" />
        {t('dl.button')}
      </a>
    </SettingsCard>
  )
}
