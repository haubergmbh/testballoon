import { useLang } from '../i18n.js'
import { isSmall, minutesNote, rateOf, sourceCount, stopNote } from '../loadtest.js'

const LONG_MIN = 10 // from here on a test costs enough to say it louder

// What a load test costs. credit: { balance, topup } as far as known; it may be a few minutes old, so it never blocks the
// start; without it the engine says what is left (choice.minutes). cloud: from the servers of our engine, else from the own runner.
export function LoadCost({ form, choice = {}, errors, credit, planKind, cloud = true }) {
  const { t } = useLang()
  if (!cloud || (form.free && isSmall(form, choice.free, planKind))) return <p className="mb-2">{t('trig.loadNoCost')}</p>
  if (errors.length) return null
  const note = minutesNote(form, credit?.balance ?? choice.minutes, choice.rates)
  const count = sourceCount(form)
  const rate = rateOf(form, choice.rates)
  const stop = stopNote(form, choice.rates)
  return (
    <p className={'mb-2' + (note.missing ? ' text-danger' : '') + (note.n >= LONG_MIN ? ' fw-semibold' : '')}>
      {count > 1 && t('trig.loadSum', { minutes: note.n / count / rate, sources: count }) + ' '}
      {rate > 1 && t('trig.loadRate', { users: choice.rates[0].users, rate }) + ' '}
      {t(note.key, { ...note, after: note.left - note.n })} {!note.missing && t(stop.key, stop)}
      {note.missing && credit?.topup && (
        <>
          {' '}
          <a href={credit.topup} target="_blank" rel="noopener noreferrer">
            {t('trig.topup')}
          </a>
        </>
      )}
    </p>
  )
}

// Last step before a load test: what it costs, and that the user may test this site and bears the risk.
// The server refuses a start without it.
export default function LoadConfirm({ cloud = true, checked, onChange, ...cost }) {
  const { t } = useLang()
  return (
    <div className="border-top pt-3" data-part="load-confirm">
      <LoadCost cloud={cloud} {...cost} />
      <div className="form-check mb-2">
        <input id="load-confirm" type="checkbox" className="form-check-input" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <label className="form-check-label" htmlFor="load-confirm">
          {t('trig.loadConfirm')}
        </label>
      </div>
      <p className="small sqa-muted mb-0">{t(cloud ? 'trig.loadLiable' : 'trig.loadOwnRisk')}</p>
    </div>
  )
}
