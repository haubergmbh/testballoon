import { useLang } from '../i18n.js'
import { runTimes } from '../loadtest.js'
import { zoneName } from '../zones.js'

// How long the run takes as a whole: lead time until the slowest zone is ready, then the test.
export default function LoadTimes({ form, choice }) {
  const { t } = useLang()
  if (!(Number(form.duration) > 0)) return null
  const { lead, test, total, waitFor } = runTimes(form, choice)
  return (
    <div className="sqa-times mb-2" data-part="load-times">
      <i className="bi bi-clock" aria-hidden="true" />
      <div>
        <strong className="d-block">{lead[1] ? t('trig.timeTotal', { least: total[0], longest: total[1] }) : t('trig.timeNow', { n: test })}</strong>
        {lead[1] > 0 && (
          <span className="small sqa-muted">
            {t('trig.timeLead', { zones: waitFor.map((z) => zoneName(t, z)).join(', '), least: lead[0], longest: lead[1], test })}
          </span>
        )}
      </div>
    </div>
  )
}
