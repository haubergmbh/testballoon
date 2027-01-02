import { useLang } from '../i18n.js'
import { sourcesIn, timeText, usersText } from '../loadtest.js'
import { zoneName } from '../zones.js'

// What is about to start, before the confirmation. what: name of the saved test or the page. cloud: from zones of our engine.
export default function LoadSummary({ target, what, form, cloud = true }) {
  const { t } = useLang()
  const from = cloud
    ? form.zones.map((z) => zoneName(t, z) + (sourcesIn(form, z) > 1 ? ` (${t('trig.sourceN', { n: sourcesIn(form, z) })})` : '')).join(', ')
    : t('zone.local')
  const load = t(cloud && Number(form.rampup) > 0 ? 'trig.sumTestRamp' : 'trig.sumTest', {
    users: usersText(t, form.threads),
    time: timeText(t, form.duration),
    ramp: timeText(t, form.rampup),
  })
  return (
    <dl className="sqa-summary mb-3">
      {[
        ['trig.target', target],
        ['trig.sumWhat', what],
        ['trig.sumLoadLabel', load],
        ['trig.sumFrom', from],
      ]
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <div key={k}>
            <dt>{t(k)}</dt>
            <dd>{v}</dd>
          </div>
        ))}
    </dl>
  )
}
