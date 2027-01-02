import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { isAway } from '../whenback.js'
import { useLang } from '../i18n.js'
import { againTarget } from '../again.js'
import { againForm, atPlaces, atValues, fitDuration, fitsTarget, isSmall, loadBounds, loadErrors, loadPayload, startZones } from '../loadtest.js'
import LoadConfirm from './LoadConfirm.jsx'
import { LoadDuration, LoadLeast } from './LoadDuration.jsx'
import LoadLimit from './LoadLimit.jsx'
import LoadSummary from './LoadSummary.jsx'
import LoadTimes from './LoadTimes.jsx'
import PagePick from './PagePick.jsx'
import { StepsFoot, StepsHead } from './Steps.jsx'
import TargetField from './TargetField.jsx'
import ZoneChoice from './ZoneChoice.jsx'
import { withDefaults } from '../settingsdefaults.js'
import { FieldLabel } from './Help.jsx'

// Start dialog of a load test in three steps: what and how much, from where, check and start. It begins with the
// saved settings, changeable for this run only.
export default function LoadRunModal({ pending, chooser = null, targets, targetUuid, credit, onConfirm, onCancel }) {
  const { t } = useLang()
  const [chosen, setChosen] = useState((pending.again && againTarget(targets, pending.target)) || targetUuid || '')
  const target = (targets.find((x) => x.uuid === chosen) || {}).domain || pending.target || ''
  const [wanted, setForm] = useState(null) // null = loading
  const [choice, setChoice] = useState({ zones: [] }) // what the runner engine offers
  const [recordings, setRecordings] = useState([])
  const [failed, setFailed] = useState('') // key of the message
  const [agreed, setAgreed] = useState('') // the values the user confirmed; any change asks again

  const [step, setStep] = useState(0)

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onCancel])
  useEffect(() => {
    let alive = true
    setForm(null)
    setFailed('')
    Promise.all([api.sqaConfigRead('performance', chosen), api.loadZones().catch(() => ({ zones: [] })), api.specs(false, true).catch(() => ({ specs: [] }))])
      .then(([r, engine, saved]) => {
        if (!alive) return
        setRecordings((saved.specs || []).filter((s) => fitsTarget(s, target)))
        const cfg = withDefaults('performance', r.config, r.meta || {})
        setChoice(engine)
        setForm({
          free: true,
          zones: startZones(engine.zones),
          sources: {},
          threads: cfg.threads,
          rampup: cfg.rampup,
          duration: cfg.duration,
          plan: pending.spec,
          path: cfg.target_path,
          ...(pending.again ? againForm(pending.again, engine.zones) : {}),
        })
      })
      .catch((e) => alive && setFailed(isAway(e) ? 'run.err.account_unavailable' : 'trig.loadReadFailed'))
    return () => {
      alive = false
    }
  }, [chosen, target, pending])

  const plan = wanted && recordings.some((s) => s.uuid === wanted.plan) ? wanted.plan : '' // a saved test runs against its own site only
  const planKind = recordings.find((s) => s.uuid === plan)?.kind
  const form = wanted && fitDuration(wanted, choice, planKind)
  const errors = form ? loadErrors(form, choice, planKind) : []
  const values = JSON.stringify([form, plan, chosen])
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }))
  const noZones = !!form && !choice.zones.length
  const blocked = !form || noZones || [atValues, atPlaces, (all) => all][step](errors).length > 0 || (step === 2 && agreed !== values)
  const submit = (e) => {
    e.preventDefault()
    if (blocked) return
    if (step < 2) setStep(step + 1)
    else if (agreed === values)
      onConfirm({ ...loadPayload({ ...form, plan }), ...(form.free && isSmall(form, choice.free, planKind) ? { free: true } : {}) }, chosen)
  }
  const title = t('trig.confirmLoadTitle')

  return (
    <div className="sqa-modal-backdrop" onClick={onCancel} role="presentation">
      <div
        className={'sqa-card sqa-modal sqa-modal--steps' + (step === 1 ? ' sqa-modal--wide' : '')}
        onClick={(e) => e.stopPropagation()}

        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <form onSubmit={submit} noValidate>
          <div className="sqa-card-header">
            <h2 className="h6 mb-0">{title}</h2>
          </div>
          <div className="sqa-card-body">
            <StepsHead names={[t('trig.stepTest'), t('trig.stepPlaces'), t('trig.stepStart')]} step={step} onStep={setStep} />
            {step === 0 && (
              <>
                <TargetField id="load" targets={targets} domain={target} value={chosen} onChange={setChosen} />
                {chooser}
              </>
            )}
            {failed && <p className="text-danger small">{t(failed)}</p>}
            {!form && !failed && <p className="sqa-muted">{t('runs.loading')}</p>}
            {form && step === 0 && (
              <>
                <div className="mb-3">
                  <FieldLabel htmlFor="load-plan" className="small" help={t('help.load.plan')}>
                    {t('trig.loadPlan')}
                  </FieldLabel>
                  <select id="load-plan" className="form-select" value={plan} onChange={(e) => set('plan', e.target.value)}>
                    <option value="">{t('trig.loadPath', { path: form.path })}</option>
                    {recordings.map((s) => (
                      <option key={s.uuid} value={s.uuid}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                {pending.again?.plan && !plan && (
                  <p className="small text-danger" role="status">
                    {t('again.planGone')}
                  </p>
                )}
                {!plan && (
                  <div className="mb-3">
                    <PagePick key={chosen} id="load-pick" domain={target} path={form.path} onPick={(path) => set('path', path)} />
                  </div>
                )}
                <div className="row g-2 mb-3 align-items-end">
                  {['threads', 'rampup'].map((k) => {
                    const [min, max] = loadBounds(choice)[k]
                    return (
                      <div className="col-sm-4" key={k}>
                        <FieldLabel htmlFor={'load-' + k} className="small" help={t('help.load.' + k)}>
                          {t('rs.' + k, { min, max })}
                        </FieldLabel>
                        <input
                          id={'load-' + k}
                          type="number"
                          className={'form-control' + (errors.includes(k) ? ' is-invalid' : '')}
                          min={min}
                          max={max}
                          value={form[k]}
                          onChange={(e) => set(k, e.target.value)}
                        />
                        {errors.includes(k) && <div className="invalid-feedback">{t('rs.errRange')}</div>}
                      </div>
                    )
                  })}
                  <div className="col-sm-4">
                    <LoadDuration id="load-duration" form={form} choice={choice} planKind={planKind} onChange={(v) => set('duration', v)} />
                  </div>
                </div>
                <LoadLeast rates={choice.rates} form={form} />
                <LoadLimit choice={choice} />
                <p className="small sqa-muted mb-0">{t('trig.loadOnce')}</p>
                {noZones && (
                  <p className="text-danger small mt-2 mb-0" role="alert">
                    {t('run.err.engine_unavailable')}
                  </p>
                )}
              </>
            )}
            {form && step === 1 && <ZoneChoice choice={choice} form={form} errors={errors} onChange={set} planKind={planKind} credit={credit} />}
            {form && step === 2 && (
              <>
                <LoadSummary target={target} what={plan ? recordings.find((s) => s.uuid === plan).name : t('trig.loadPath', { path: form.path })} form={form} />
                <LoadTimes form={form} choice={choice} />
                <LoadConfirm
                  form={form}
                  choice={choice}
                  errors={errors}
                  credit={credit}
                  planKind={planKind}
                  checked={agreed === values}
                  onChange={(on) => setAgreed(on ? values : '')}
                />
              </>
            )}
          </div>
          <StepsFoot step={step} last={step === 2} blocked={blocked} startLabel={t('trig.loadStart')} onBack={() => setStep(step - 1)} onCancel={onCancel} />
        </form>
      </div>
    </div>
  )
}
