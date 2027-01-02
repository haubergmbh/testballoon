import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { durations, leastNote, timeText } from '../loadtest.js'
import { FieldLabel } from './Help.jsx'

// How long a load test at our engine runs. form: from fitDuration(). onChange: gets the seconds.
export function LoadDuration({ id, form, choice, planKind, onChange }) {
  const { t } = useLang()
  return (
    <>
      <FieldLabel htmlFor={id} className="small" help={t('help.load.minutes')}>
        {t('rs.duration')}
      </FieldLabel>
      <select id={id} className="form-select" value={form.duration / 60} onChange={(e) => onChange(Number(e.target.value) * 60)}>
        {durations(form, choice, planKind).map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
    </>
  )
}

// The minimum duration, where a load test is set up. form: from fitDuration(), to say when another duration is selected.
export function LoadLeast({ rates, form = {} }) {
  const { t } = useLang()
  const note = leastNote(rates)
  return (
    <>
      {note && <p className="small sqa-muted mb-1">{t(note.key, note)}</p>}
      {form.own > 0 && form.own !== form.duration && (
        <p className="small mb-1" role="status">
          {t('trig.durationNext', { own: timeText(t, form.own), time: timeText(t, form.duration) })}
        </p>
      )}
    </>
  )
}

// The same in the settings, which schedules use as well. A saved duration that is not on offer stays until it is changed.
export function LoadSettingDuration({ value, onChange, error }) {
  const { t } = useLang()
  const [choice, setChoice] = useState({})
  useEffect(() => {
    let alive = true
    api
      .loadZones()
      .then((r) => alive && setChoice(r))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  const offered = durations({ threads: 1, zones: [''] }, { ...choice, rates: null })
  const saved = Number(value) / 60
  return (
    <>
      <div className="col-sm-4">
        <FieldLabel htmlFor="load-set-duration" help={t('help.load.minutes')}>
          {t('rs.duration')}
        </FieldLabel>
        <select id="load-set-duration" className="form-select" value={saved} onChange={(e) => onChange(Number(e.target.value) * 60)}>
          {!offered.includes(saved) && <option value={saved}>{timeText(t, value)}</option>}
          {offered.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        {error}
      </div>
      {leastNote(choice.rates) && (
        <div className="col-12">
          <LoadLeast rates={choice.rates} />
          <p className="small sqa-muted mb-0">{t('rs.loadStop')}</p>
        </div>
      )}
    </>
  )
}
