import { useCallback, useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { sectionLabel } from '../labels.js'
import { startErrText } from '../runerror.js'
import { fmtDateTime, profileTz, timezones } from '../time.js'
import Clock from './Clock.jsx'
import { FieldLabel } from './Help.jsx'
import { useProof } from '../proof.js'
import { ProofNote, SiteOption } from './Proof.jsx'
import SettingsCard from './SettingsCard.jsx'

const DAYS = [1, 2, 3, 4, 5, 6, 7]
const FIELDS = ['kind', 'spec_uuid', 'domain', 'day', 'at', 'tz', 'enabled']
const suiteOf = (kind) => (kind === 'qa' ? 'smoke' : kind)
const nameOf = (t, kind) => (kind === 'set' ? t('wk.all') : sectionLabel(t, suiteOf(kind)))

// General settings: one test that starts by itself once a week. Not shown when a plugin brings schedules of its own.
export default function WeeklyTest({ readOnly = false }) {
  const { t, lang } = useLang()
  const { missing } = useProof()
  const [data, setData] = useState(null)
  const [form, setForm] = useState(null)
  const [busy, setBusy] = useState(false)
  const [sure, setSure] = useState(false)
  const [note, setNote] = useState(null) // { ok, text }

  const load = useCallback(
    () =>
      api.weekly().then((r) => {
        setData(r)
        if (!r.available) return
        const start = { kind: 'set', spec_uuid: '', domain: '', day: 1, at: '02:30', tz: profileTz(), enabled: true }
        setForm(r.plan ? Object.fromEntries(FIELDS.map((f) => [f, r.plan[f]])) : start)
      }),
    [],
  )
  useEffect(() => {
    load().catch(() => {})
  }, [load])
  if (!data?.available || !form) return null

  const { plan } = data
  const domain = form.domain || data.domains.find((d) => !missing(d)) || data.domains[0] || ''
  const set = (patch) => {
    setForm((old) => ({ ...old, ...patch }))
    setNote(null)
  }
  const dayName = (day) => new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, day))) // 2024-01-01 was a Monday
  const send = (request, done) => {
    setBusy(true)
    setNote(null)
    request
      .then(load)
      .then(() => setNote({ ok: true, text: t(done) }))
      .catch(() => setNote({ ok: false, text: t('rs.saveFailed') }))
      .finally(() => {
        setBusy(false)
        setSure(false)
      })
  }
  const fitting = data.specs.filter((s) => !s.site || s.site === domain)
  const others = data.specs.length - fitting.length
  const spec = fitting.some((s) => s.uuid === form.spec_uuid) ? form.spec_uuid : ''
  // Saved before only fitting tests were offered: it will not start, so say it before the appointment is missed.
  const planned = plan?.kind === 'qa' && data.specs.find((s) => s.uuid === plan.spec_uuid)
  const misfit = planned && planned.site && planned.site !== plan.domain
  const save = (e) => {
    e.preventDefault()
    send(api.weeklySave({ ...form, spec_uuid: spec, domain }), 'rs.saved')
  }
  const off = readOnly || busy
  const known = data.domains.includes(domain)

  return (
    <SettingsCard title={t('wk.title')} words="weekly" hint={t('set.hint.weekly')} status={plan ? t(plan.enabled ? 'wk.on' : 'wk.off') : 'none'}>
      <p className="small sqa-muted">{t('wk.intro')}</p>
      {!plan && !data.domains.length ? (
        <p className="mb-0">{t('wk.noDomain')}</p>
      ) : (
        <form onSubmit={save}>
          {misfit && <p className="alert alert-warning py-2">{t('run.err.test_other_site')}</p>}
          <FieldLabel htmlFor="wk-kind" help={t('help.wk.kind')}>
            {t('wk.kind')}
          </FieldLabel>
          <select id="wk-kind" className="form-select mb-3" value={form.kind} disabled={off} onChange={(e) => set({ kind: e.target.value, spec_uuid: '' })}>
            {data.kinds.map((k) => (
              <option key={k} value={k} disabled={k === 'qa' && !data.specs.length}>
                {nameOf(t, k)}
              </option>
            ))}
          </select>
          <FieldLabel htmlFor="wk-domain" help={t('help.wk.domain')}>
            {t('wk.domain')}
          </FieldLabel>
          <select id="wk-domain" className="form-select mb-3" value={domain} disabled={off} onChange={(e) => set({ domain: e.target.value })}>
            {!known && <SiteOption site={domain} />}
            {data.domains.map((d) => (
              <SiteOption key={d} site={d} locked={d !== domain} />
            ))}
          </select>
          <ProofNote site={domain} />
          {form.kind === 'qa' && (
            <>
              <FieldLabel htmlFor="wk-spec" help={t('help.wk.spec')}>
                {t('wk.spec')}
              </FieldLabel>
              <select id="wk-spec" className="form-select" value={spec} required disabled={off} onChange={(e) => set({ spec_uuid: e.target.value })}>
                <option value="">…</option>
                {fitting.map((s) => (
                  <option key={s.uuid} value={s.uuid}>
                    {s.name}
                  </option>
                ))}
              </select>
              <div className="small sqa-muted mt-1 mb-3" role="status">
                {!fitting.length ? t('run.noSpecsSite', { domain }) : others > 0 && t('tests.others', { n: others })}
              </div>
            </>
          )}
          <div className="row">
            <div className="col-sm-4 mb-3">
              <FieldLabel htmlFor="wk-day" help={t('help.wk.day')}>
                {t('wk.day')}
              </FieldLabel>
              <select id="wk-day" className="form-select" value={form.day} disabled={off} onChange={(e) => set({ day: Number(e.target.value) })}>
                {DAYS.map((d) => (
                  <option key={d} value={d}>
                    {dayName(d)}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-sm-3 mb-3">
              <FieldLabel htmlFor="wk-at" help={t('help.wk.at')}>
                {t('wk.at')}
              </FieldLabel>
              <input id="wk-at" type="time" className="form-control" value={form.at} required disabled={off} onChange={(e) => set({ at: e.target.value })} />
            </div>
            <div className="col-sm-5 mb-3">
              <FieldLabel htmlFor="wk-tz" help={t('help.wk.tz')}>
                {t('tz.title')}
              </FieldLabel>
              <select id="wk-tz" className="form-select" value={form.tz} disabled={off} onChange={(e) => set({ tz: e.target.value })}>
                {timezones(form.tz).map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="small sqa-muted">
            {t('tz.now')}: <Clock now={data.now} timeZone={form.tz} />
          </p>
          <div className="form-check form-switch">
            <input
              id="wk-on"
              type="checkbox"
              className="form-check-input"
              checked={form.enabled}
              disabled={off}
              onChange={(e) => set({ enabled: e.target.checked })}
            />
            <label className="form-check-label" htmlFor="wk-on">
              {t('wk.enabled')}
            </label>
          </div>
          {plan?.last_slot && (
            <p className="small mt-3 mb-0">
              {t('wk.last')}: {fmtDateTime(String(plan.last_slot))},{' '}
              <span className={plan.last_reason ? 'text-danger' : ''}>
                {plan.last_reason ? t('wk.missed', { reason: startErrText(t, plan.last_reason) }) : t('wk.started')}
              </span>
            </p>
          )}
          {!readOnly && (
            <div className="d-flex flex-wrap gap-2 mt-3">
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !domain}>
                {t(busy ? 'rs.saving' : 'rs.save')}
              </button>
              {plan && (
                <button
                  type="button"
                  className={'btn btn-sm ' + (sure ? 'btn-danger' : 'btn-outline-secondary')}
                  disabled={busy}
                  onClick={() => (sure ? send(api.weeklyDelete(), 'wk.deleted') : setSure(true))}
                >
                  {t(sure ? 'wk.sure' : 'wk.delete')}
                </button>
              )}
            </div>
          )}
        </form>
      )}
      <div className="small mt-2" role="status">
        {note && <span className={note.ok ? 'text-success' : 'text-danger'}>{note.text}</span>}
      </div>
    </SettingsCard>
  )
}
