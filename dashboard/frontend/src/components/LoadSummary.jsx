import { useLang } from '../i18n.js'
import { isSmall, minutesNote, rateOf, runTimes, sourceCount, sourcesIn, timeText, usersText } from '../loadtest.js'
import { zoneName } from '../zones.js'
import LoadProviders from './LoadProviders.jsx'

// What a load test costs. credit: { balance, topup } as far as known; it may be a few minutes old, so it never blocks the
// start; without it the engine says what is left (choice.minutes). cloud: from the servers of our engine, else from the own runner.
function LoadCost({ form, choice, errors, credit, planKind, cloud }) {
  const { t } = useLang()
  if (!cloud || (form.free && isSmall(form, choice.free, planKind))) return <div className="sqa-loadcost">{t('trig.loadNoCost')}</div>
  if (errors.length) return null
  const note = minutesNote(form, credit?.balance ?? choice.minutes, choice.rates)
  const count = sourceCount(form)
  const rate = rateOf(form, choice.rates)
  return (
    <div className="sqa-loadcost" data-part="load-cost" aria-live="polite">
      <div className="small sqa-muted">{t('trig.costMost')}</div>
      <div>
        <strong className="sqa-loadcost-no">{note.n}</strong> {t('trig.costMinutes')}
      </div>
      {(count > 1 || rate > 1) && (
        <div className="small sqa-muted">
          {count > 1 && t('trig.loadSum', { minutes: note.n / count / rate, sources: count })}{' '}
          {rate > 1 && t('trig.loadRate', { users: choice.rates[0].users, rate })}
        </div>
      )}
      {note.key && (
        <div className={'small ' + (note.missing ? 'text-danger fw-semibold' : 'sqa-muted')}>{t(note.key, { ...note, after: note.left - note.n })}</div>
      )}
      {note.missing && credit?.topup && (
        <a className="small" href={credit.topup} target="_blank" rel="noopener noreferrer">
          {t('trig.topup')}
        </a>
      )}
    </div>
  )
}

// What is about to start, next to every step. what: name of the saved test or the page. cloud: from zones of our engine.
// placed: the user has seen the step with the locations, before that the preselected ones are not named.
export default function LoadSummary({ target, what, form, choice = {}, errors, credit, planKind, cloud = true, placed = true }) {
  const { t } = useLang()
  const places = cloud
    ? form.zones.map((z) => zoneName(t, z) + (sourcesIn(form, z) > 1 ? ` (${t('trig.sourceN', { n: sourcesIn(form, z) })})` : '')).join(', ')
    : t('zone.local')
  const from = placed ? places : t('trig.sumFromNext')
  const valid = !errors.some((e) => ['threads', 'rampup', 'duration'].includes(e))
  const load =
    valid &&
    t(cloud && Number(form.rampup) > 0 ? 'trig.sumTestRamp' : 'trig.sumTest', {
      users: usersText(t, form.threads),
      time: timeText(t, form.duration),
      ramp: timeText(t, form.rampup),
    })
  const [least, longest] = runTimes(form).total
  return (
    <>
      <h3 className="h6 mb-0">{t('trig.sumTitle')}</h3>
      <dl className="sqa-summary mb-0">
        {[
          ['globe2', 'trig.target', target],
          ['file-earmark-text', 'trig.sumWhat', what],
          ['people', 'trig.sumLoadLabel', load],
          ['geo-alt', 'trig.sumFrom', from],
          ['clock', 'trig.sumResult', cloud && valid && t('trig.sumResultIn', { least, longest })],
        ]
          .filter(([, , v]) => v)
          .map(([icon, k, v]) => (
            <div key={k}>
              <i className={'bi bi-' + icon} aria-hidden="true" />
              <dt>{t(k)}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
      {cloud && placed && <LoadProviders zones={form.zones} />}
      <LoadCost form={form} choice={choice} errors={errors} credit={credit} planKind={planKind} cloud={cloud} />
    </>
  )
}
