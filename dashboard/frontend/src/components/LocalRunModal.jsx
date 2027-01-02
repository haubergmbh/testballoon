import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { targetHost } from '../errors.js'
import {
  againForm,
  atPlaces,
  atValues,
  loadBounds,
  loadErrors,
  loadPayload,
  fitDuration,
  outOfBounds,
  pathOf,
  PREVIEW_BOUNDS,
  PREVIEW_DEFAULTS,
  startZones,
  fitsTarget,
} from '../loadtest.js'
import { FieldLabel } from './Help.jsx'
import AddressField, { asUrl } from './AddressField.jsx'
import PagePick from './PagePick.jsx'
import { PluginSlot } from './PluginView.jsx'
import PagesNote from './PagesNote.jsx'
import LoadConfirm from './LoadConfirm.jsx'
import { LoadDuration, LoadLeast } from './LoadDuration.jsx'
import LoadFrame from './LoadFrame.jsx'
import LoadLimit from './LoadLimit.jsx'
import LoadSummary from './LoadSummary.jsx'
import ZoneChoice from './ZoneChoice.jsx'
import { lacksPages } from '../pagecount.js'
import { useProof } from '../proof.js'
import { fitsSite } from '../site.js'
import { LOCAL_ZONE } from '../zones.js'

const PAGES = 'pages' // the choice "entered pages" beside the saved tests

// Start dialog of the local runner: the address (of the saved test, else the site in view), for QA also the saved test, for
// the load test its few values, or the zones of our engine once it is connected. The server checks the
// domain proof again; proven domains are offered here. A load test is started in steps, the locations only for our engine. only: 'pages' or 'saved' = the kind of QA test chosen in chooser.
// onAddTest: opens the templates, null = the user may not add tests. onAddPages(domain): opens the page list, null = the
// user may not change it. start: starts another test instead, such as the search for pages of a plugin (slot pages-bar).
export default function LocalRunModal({
  pending,
  only = '',
  chooser = null,
  label,
  onConfirm,
  onCancel,
  onOpenView,
  onAddTest = null,
  onAddPages = null,
  start = null,
}) {
  const { t } = useLang()
  const proof = useProof()
  const qa = pending.kind === 'qa'
  const isLoad = pending.kind === 'performance'
  const [wanted, setLoad] = useState({ ...PREVIEW_DEFAULTS, ...(pending.again ? againForm(pending.again, []) : {}), zones: [], sources: {} })
  const [choice, setChoice] = useState({ zones: [] }) // what our engine offers; no zones while it is not connected
  const [cloud, setCloud] = useState(isLoad && !!pending.spec) // a saved load test runs in our engine only
  const load = cloud ? fitDuration(wanted, choice) : wanted
  const bounds = cloud ? loadBounds(choice) : PREVIEW_BOUNDS
  const errors = !isLoad ? [] : cloud ? loadErrors(load, choice) : outOfBounds(load, bounds)
  const [agreed, setAgreed] = useState('') // the values the user confirmed; any change asks again
  const setValue = (k, v) => setLoad((l) => ({ ...l, [k]: v }))
  const [step, setStep] = useState(0)
  const [placed, setPlaced] = useState(!!pending.again) // a test that runs again has its locations already
  const [domains, setDomains] = useState(null) // null = loading
  const [specs, setSpecs] = useState(null)
  const [url, setUrl] = useState(pending.again ? `https://${targetHost(pending.target)}${pending.again.path || '/'}` : asUrl(pending.target))
  const [picked, setSpec] = useState(pending.spec)
  const site = targetHost(url.trim())
  const fitting = (specs || []).filter((s) => fitsSite(s, site)) // the saved tests of this website and those without one
  const others = (specs || []).length - fitting.length
  const fits = !qa || !specs || picked === PAGES || fitting.some((s) => s.uuid === picked)
  const spec = only === 'pages' ? PAGES : fits ? picked : ''
  const saved = spec !== PAGES && fitting.find((s) => s.uuid === spec)
  const [pages, setPages] = useState([]) // entered by the user, of every domain
  const [pagesRead, setPagesRead] = useState(false)
  const [withPages, setWithPages] = useState(true)
  const [withShots, setWithShots] = useState(pending.pick?.shots !== false)

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onCancel])
  useEffect(() => {
    if (!isLoad)
      api
        .pages()
        .then((r) => {
          setPages(r.pages || [])
          setPagesRead(true)
        })
        .catch(() => {})
    if (isLoad) {
      api
        .loadZones()
        .then((r) => {
          setChoice(r)
          const old = pending.again && againForm(pending.again, r.zones)
          setLoad((l) => ({ ...l, zones: startZones(r.zones), ...(old ? { zones: old.zones, sources: old.sources } : {}) }))
          if (old && r.zones.length && !pending.again.zones.includes(LOCAL_ZONE)) setCloud(true)
        })
        .catch(() => {})
      api
        .specs(false, true)
        .then((r) => setSpecs(r.specs || []))
        .catch(() => setSpecs([]))
    }
    if (qa)
      api
        .specs()
        .then((r) => setSpecs(r.specs || []))
        .catch(() => setSpecs([]))
  }, [qa, isLoad, pending.again])

  const chooseSpec = (uuid) => {
    setSpec(uuid)
    const s = (specs || []).find((x) => x.uuid === uuid)
    if (s && (s.address || s.target)) setUrl(asUrl(s.address || s.target))
  }
  const plans = (specs || []).filter((s) => fitsTarget(s, url)) // load tests of this site
  const plan = plans.some((s) => s.uuid === spec) ? spec : ''
  const loadValues = JSON.stringify([load, cloud, url, plan])
  const count = pages.filter((p) => p.domain === targetHost(url.trim())).length
  const noSpecs = qa && only !== 'pages' && specs !== null && specs.length === 0 && !pages.length
  const noFit = qa && only !== 'pages' && others > 0 && !fitting.length && (only === 'saved' || !pages.length)
  const noPages = qa && spec === PAGES && pagesRead && domains !== null && lacksPages(pages, url)
  const steps = !isLoad ? [] : cloud ? ['Test', 'Places', 'Start'] : ['Test', 'Start']
  const at = isLoad ? steps[step] : 'Test'
  const last = step >= steps.length - 1
  // Nothing chosen yet or another website: the newest saved test of this site, as the list is sorted. An earlier run whose test is gone stays open.
  useEffect(() => {
    if (!qa || only === 'pages' || (picked && fits) || (pending.pick && !picked) || !specs || (only !== 'saved' && pages.length)) return
    const newest = fitting[0]
    if (newest && picked) setSpec(newest.uuid)
    else if (newest) chooseSpec(newest.uuid)
  }, [specs, only, site]) // eslint-disable-line react-hooks/exhaustive-deps -- a later change of the path keeps the choice
  const blocked =
    noSpecs ||
    domains === null ||
    !url.trim() ||
    (qa && !spec) ||
    (last ? errors : at === 'Test' ? atValues(errors) : atPlaces(errors)).length > 0 ||
    (isLoad && last && agreed !== loadValues)
  const submit = (e) => {
    e.preventDefault()
    if (blocked) return
    if (!last) {
      if (steps[step + 1] === 'Places') setPlaced(true)
      return setStep(step + 1)
    }
    const values = cloud ? loadPayload({ ...load, path: pathOf(url.trim()), plan }) : { threads: Number(load.threads), duration: Number(load.duration) }
    onConfirm(
      url.trim(),
      !qa ? (isLoad || withPages ? {} : { pages: false }) : spec === PAGES ? { suite: PAGES, ...(withShots ? {} : { shots: false }) } : { spec_uuid: spec },
      isLoad ? values : undefined,
    )
  }

  const body = (
    <>
      {pending.kind === 'suite' && <p className="small sqa-muted">{t('ov.suiteLocal')}</p>}
      {at === 'Test' && chooser}
      {noSpecs ? (
        <p className="mb-0">{t(onAddTest ? 'run.noSpecsHint' : 'lib.emptyNoRight')}</p>
      ) : (
        at === 'Test' && (
          <>
            <AddressField id="lr" value={url} onChange={setUrl} view={pending.view} onDomains={setDomains} />
            {qa && only !== 'pages' && (
              <div className="mt-3">
                <FieldLabel htmlFor="lr-spec" className="small" help={t('help.tests.spec')}>
                  {t('run.spec')}
                </FieldLabel>
                <select id="lr-spec" className="form-select" value={spec} onChange={(e) => chooseSpec(e.target.value)} required>
                  <option value="" />
                  {only !== 'saved' && pages.length > 0 && <option value={PAGES}>{t('pages.test', { n: count })}</option>}
                  {fitting.map((s) => (
                    <option key={s.uuid} value={s.uuid}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <div className="small sqa-muted mt-1" role="status">
                  {noFit ? t('run.noSpecsSite', { domain: site }) : others > 0 && t('tests.others', { n: others })}
                </div>
                {saved && <div className="small sqa-muted">{t(saved.screenshots === false ? 'start.noShots' : 'start.shots')}</div>}
              </div>
            )}
            {qa && spec === PAGES && (
              <div className="form-check mt-2">
                <input
                  id="lr-shots"
                  type="checkbox"
                  className="form-check-input"
                  checked={withShots}
                  aria-describedby="lr-shots-text"
                  onChange={(e) => setWithShots(e.target.checked)}
                />
                <label className="form-check-label" htmlFor="lr-shots">
                  {t('start.withShots')}
                </label>
                <div id="lr-shots-text" className="small sqa-muted">
                  {t(withShots ? 'start.withShotsText' : 'start.onlyLoad')}
                </div>
              </div>
            )}
            {isLoad && !(cloud && plan) && targetHost(url.trim()) && (
              <div className="mt-2">
                <PagePick
                  id="lr-pick"
                  domain={targetHost(url.trim())}
                  path={pathOf(url.trim())}
                  onPick={(path) => setUrl(`https://${targetHost(url.trim())}${path}`)}
                />
              </div>
            )}
            {!qa &&
              !isLoad &&
              count > 0 &&
              (pending.kind === 'suite' ? (
                <p className="small mt-2 mb-0">{t('pages.suite', { n: count })}</p>
              ) : (
                <div className="form-check mt-2">
                  <input id="lr-pages" type="checkbox" className="form-check-input" checked={withPages} onChange={(e) => setWithPages(e.target.checked)} />
                  <label className="form-check-label" htmlFor="lr-pages">
                    {t('pages.with', { n: count })}
                  </label>
                </div>
              ))}
            <PagesNote kind={pending.kind} entered={withPages ? count : 0} />
            <div role="status">
              {noPages && (
                <p className="small mt-2 mb-0">
                  {t('pages.missing', { domain: targetHost(url.trim()) })} {!onAddPages && t('pages.missingAdmin')}
                </p>
              )}
            </div>
            {qa && spec === PAGES && onAddPages && domains?.includes(targetHost(url.trim())) && (
              <div className="mt-2">
                <button type="button" className="btn btn-link btn-sm p-0 mb-2" onClick={() => onAddPages(targetHost(url.trim()))}>
                  {t('pages.open')}
                </button>
                <PluginSlot name="pages-bar" start={start} canStart domain={targetHost(url.trim())} />
              </div>
            )}
            {domains !== null && domains.length === 0 && !proof.missing(targetHost(url.trim())) && (
              <div className="small mt-2">
                {t('run.noDomain')}{' '}
                <button type="button" className="btn btn-link btn-sm p-0 align-baseline" onClick={() => onOpenView('domains')}>
                  {t('run.openDomains')}
                </button>
              </div>
            )}
            {isLoad && (
              <>
                {choice.zones.length > 0 && (
                  <div className="mt-3">
                    <FieldLabel htmlFor="lr-from" className="small" help={t('help.load.from')}>
                      {t('trig.from')}
                    </FieldLabel>
                    <select
                      id="lr-from"
                      className="form-select"
                      value={cloud ? 'cloud' : 'own'}
                      onChange={(e) => setCloud(e.target.value === 'cloud')}
                      aria-describedby={cloud ? 'lr-from-note' : undefined}
                    >
                      <option value="own">{t('trig.fromOwn')}</option>
                      <option value="cloud">{t('trig.fromCloud')}</option>
                    </select>
                    {cloud && (
                      <p id="lr-from-note" className="small sqa-muted mt-1 mb-0">
                        {choice.minutes == null ? t('trig.cloudPaid') : t('trig.cloudPaidLeft', { n: choice.minutes })}
                      </p>
                    )}
                  </div>
                )}
                {cloud && plans.length > 0 && (
                  <div className="mt-3">
                    <FieldLabel htmlFor="lr-plan" className="small" help={t('help.load.plan')}>
                      {t('trig.loadPlan')}
                    </FieldLabel>
                    <select id="lr-plan" className="form-select" value={plan} onChange={(e) => setSpec(e.target.value)}>
                      <option value="">{t('trig.loadAddress')}</option>
                      {plans.map((s) => (
                        <option key={s.uuid} value={s.uuid}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="row g-2 mt-2 mb-3 align-items-end">
                  {Object.entries(bounds)
                    .filter(([k]) => !cloud || k !== 'duration')
                    .map(([k, [min, max]]) => (
                      <div className={cloud ? 'col-sm-4' : 'col-sm-6'} key={k}>
                        <FieldLabel htmlFor={'lr-' + k} className="small" help={t('help.load.' + k)}>
                          {t((cloud ? 'rs.' : 'trig.preview.') + k, { min, max })}
                        </FieldLabel>
                        <input
                          id={'lr-' + k}
                          type="number"
                          className={'form-control' + (errors.includes(k) ? ' is-invalid' : '')}
                          min={min}
                          max={max}
                          value={load[k]}
                          onChange={(e) => setValue(k, e.target.value)}
                        />
                        {errors.includes(k) && <div className="invalid-feedback">{t('trig.preview.range', { min, max })}</div>}
                      </div>
                    ))}
                  {cloud && (
                    <div className="col-sm-4">
                      <LoadDuration id="lr-duration" form={load} choice={choice} onChange={(v) => setValue('duration', v)} />
                    </div>
                  )}
                </div>
                {cloud && <LoadLeast rates={choice.rates} form={load} />}
                {cloud ? <LoadLimit choice={choice} /> : <p className="small sqa-muted mb-0">{t('trig.preview.hint')}</p>}
              </>
            )}
          </>
        )
      )}
    </>
  )
  if (isLoad)
    return (
      <LoadFrame
        title={label}
        names={steps.map((s) => t('trig.step' + s))}
        step={step}
        blocked={blocked}
        onStep={setStep}
        onSubmit={submit}
        onCancel={onCancel}
        side={
          <LoadSummary
            target={targetHost(url.trim())}
            what={cloud && plan ? plans.find((s) => s.uuid === plan).name : t('trig.loadPath', { path: pathOf(url.trim()) })}
            form={load}
            choice={choice}
            errors={errors}
            cloud={cloud}
            placed={placed || !cloud}
          />
        }
      >
        {body}
        {at === 'Places' && <ZoneChoice choice={choice} form={load} errors={errors} onChange={setValue} />}
        {at === 'Start' && (
          <LoadConfirm form={load} choice={choice} cloud={cloud} checked={agreed === loadValues} onChange={(on) => setAgreed(on ? loadValues : '')} />
        )}
      </LoadFrame>
    )
  return (
    <div className="sqa-modal-backdrop" onClick={onCancel} role="presentation">
      <div className="sqa-card sqa-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={label}>
        <form onSubmit={submit}>
          <div className="sqa-card-header">
            <h2 className="h6 mb-0">{label}</h2>
          </div>
          <div className="sqa-card-body">{body}</div>
          <div className="d-flex justify-content-end gap-2 p-3 pt-0">
            <button type="button" className="btn btn-outline-secondary btn-sm" onClick={onCancel}>
              {t('trig.cancel')}
            </button>
            {(noSpecs || noFit) && onAddTest ? (
              <button type="button" className="btn btn-primary btn-sm" onClick={onAddTest}>
                {t('run.pickTemplate')}
              </button>
            ) : (
              <button type="submit" className="btn btn-primary btn-sm" disabled={blocked}>
                {t('trig.confirmStart')}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  )
}
