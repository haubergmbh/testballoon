import { useLang } from '../i18n.js'
import { isSmall, LEAD_TIME, runTimes, stopNote, timeText } from '../loadtest.js'

// Last step before a load test: how it goes on, and that the user may test this site and bears the risk. The server refuses a
// start without it. cloud: from the servers of our engine, else from the own runner.
export default function LoadConfirm({ cloud = true, form, choice = {}, planKind, checked, onChange }) {
  const { t } = useLang()
  const [least, longest] = runTimes(form).total
  const stop = stopNote(form, choice.rates)
  return (
    <div data-part="load-confirm">
      {cloud && (
        <>
          <h3 className="h6">{t('trig.flow')}</h3>
          <ol className="sqa-loadflow">
            {[
              ['trig.flowReady', t('trig.flowReadyNote', { least: LEAD_TIME[0], longest: LEAD_TIME[1] })],
              ['trig.flowLoad', timeText(t, form.duration)],
              ['trig.sumResult', t('trig.sumResultIn', { least, longest })],
            ].map(([k, note]) => (
              <li key={k}>
                <strong>{t(k)}</strong>
                <span>{note}</span>
              </li>
            ))}
          </ol>
          {!(form.free && isSmall(form, choice.free, planKind)) && <p className="mb-4">{t(stop.key, stop)}</p>}
        </>
      )}
      <h3 className="h6">{t('trig.confirmHead')}</h3>
      <div className="sqa-loadagree form-check">
        <input id="load-confirm" type="checkbox" className="form-check-input" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <label className="form-check-label" htmlFor="load-confirm">
          {t('trig.loadConfirm')}
        </label>
      </div>
      <p className="small sqa-muted mb-0">{t(cloud ? 'trig.loadLiable' : 'trig.loadOwnRisk')}</p>
    </div>
  )
}
