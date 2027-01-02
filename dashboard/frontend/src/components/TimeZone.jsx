import { useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { automaticTz, chosenTz, setTimezone, timezones } from '../time.js'
import { FieldLabel } from './Help.jsx'
import Clock from './Clock.jsx'
import SettingsCard from './SettingsCard.jsx'

// General settings: the time zone of all times in this dashboard. Automatic = profile or browser.
export default function TimeZone({ readOnly = false }) {
  const { t } = useLang()
  const [zone, setZone] = useState(chosenTz())
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState(null) // { ok, text }

  const save = (e) => {
    e.preventDefault()
    setBusy(true)
    setNote(null)
    api
      .timezoneSave(zone)
      .then(() => {
        setTimezone(zone)
        setNote({ ok: true, text: t('rs.saved') })
      })
      .catch(() => setNote({ ok: false, text: t('rs.saveFailed') }))
      .finally(() => setBusy(false))
  }

  return (
    <SettingsCard title={t('tz.title')} words="timezone" hint={t('set.hint.timezone')} status={chosenTz() || automaticTz()}>
      <form onSubmit={save}>
        <FieldLabel htmlFor="tz-zone" help={t('help.timezone')}>
          {t('tz.label')}
        </FieldLabel>
        <select
          id="tz-zone"
          className="form-select"
          value={zone}
          disabled={readOnly || busy}
          onChange={(e) => {
            setZone(e.target.value)
            setNote(null)
          }}
        >
          <option value="">{t('tz.auto', { zone: automaticTz() })}</option>
          {timezones(zone).map((z) => (
            <option key={z} value={z}>
              {z}
            </option>
          ))}
        </select>
        <p className="small mt-2 mb-0">
          {t('tz.now')}: <Clock timeZone={zone || automaticTz()} />
        </p>
        {!readOnly && (
          <button type="submit" className="btn btn-primary btn-sm mt-3" disabled={busy}>
            {t(busy ? 'rs.saving' : 'rs.save')}
          </button>
        )}
        <div className="small mt-2" role="status">
          {note && <span className={note.ok ? 'text-success' : 'text-danger'}>{note.text}</span>}
        </div>
      </form>
    </SettingsCard>
  )
}
