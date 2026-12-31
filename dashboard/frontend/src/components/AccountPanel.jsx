// Page "Account": the admin of this installation and its version.
import { useLang } from '../i18n.js'

export default function AccountPanel({ info }) {
  const { t } = useLang()
  return (
    <div className="row g-3">
      <div className="col-md-6">
        <div className="sqa-card h-100">
          <div className="sqa-card-header">
            <h2 className="h6 sqa-muted text-uppercase small mb-0">{t('acc.admin')}</h2>
          </div>
          <div className="sqa-card-body">
            <div className="small sqa-muted">{t('acc.email')}</div>
            <div className="text-break">{info.email || '—'}</div>
            <div className="small sqa-muted mb-3">{t('acc.emailHint')}</div>
            {info.passwordUrl && (
              <a className="btn btn-sm btn-outline-primary" href={info.passwordUrl}>
                {t('nav.password')}
              </a>
            )}
          </div>
        </div>
      </div>
      <div className="col-md-6">
        <div className="sqa-card h-100">
          <div className="sqa-card-header">
            <h2 className="h6 sqa-muted text-uppercase small mb-0">{t('acc.install')}</h2>
          </div>
          <div className="sqa-card-body">
            <div className="small sqa-muted">{t('acc.edition')}</div>
            <div className="mb-2">{info.edition ? t(info.edition) : '—'}</div>
            <div className="small sqa-muted">{t('acc.version')}</div>
            <div className="text-break">{info.version || '—'}</div>
          </div>
        </div>
      </div>
    </div>
  )
}
