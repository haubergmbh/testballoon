import { useLang } from '../i18n.js'
import { SiteOption } from './Proof.jsx'

// The domain a run tests, a choice once the dashboard has several (ui.TargetField for plugins).
// targets: [{ uuid, domain, label }] of the control, domain: the one in view, value: chosen uuid ('' = domain).
export default function TargetField({ id = 'run', targets = [], domain = '', value, onChange }) {
  const { t } = useLang()
  if (targets.length < 2) {
    return domain ? (
      <div className="sqa-run-url mb-3">
        <span className="sqa-muted">{t('trig.target')}:</span> <span className="sqa-run-url-val">{domain}</span>
      </div>
    ) : null
  }
  const current = targets.find((x) => (value ? x.uuid === value : x.domain === domain))
  return (
    <div className="sqa-boxfield sqa-boxfield--site mb-3">
      <i className="bi bi-globe2" aria-hidden="true" />
      <label htmlFor={id + '-target'}>{t('run.domain')}</label>
      <select id={id + '-target'} className="form-select" value={current ? current.uuid : ''} onChange={(e) => onChange(e.target.value)}>
        {!current && <option value="">{domain}</option>}
        {targets.map((x) => (
          <SiteOption key={x.uuid} value={x.uuid} site={x.domain} label={x.label ? `${x.label} — ${x.domain}` : x.domain} />
        ))}
      </select>
    </div>
  )
}
