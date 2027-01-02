import { useLang } from '../i18n.js'
import { LEAD_TIME, runTimes } from '../loadtest.js'

// How long the run takes as a whole: lead time until all zones are ready, then the test.
export default function LoadTimes({ form }) {
  const { t } = useLang()
  if (!(Number(form.duration) > 0)) return null
  const { test, total } = runTimes(form)
  return (
    <div className="sqa-times mb-2" data-part="load-times">
      <i className="bi bi-clock" aria-hidden="true" />
      <div>
        <strong className="d-block">{t('trig.timeTotal', { least: total[0], longest: total[1] })}</strong>
        <span className="small sqa-muted">{t('trig.timeLead', { least: LEAD_TIME[0], longest: LEAD_TIME[1], test })}</span>
      </div>
    </div>
  )
}
