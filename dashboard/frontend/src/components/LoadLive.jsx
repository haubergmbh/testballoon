import { useEffect, useMemo, useState } from 'react'
import { api } from '../api.js'
import { localeFor } from '../time.js'
import { useLang } from '../i18n.js'
import { rate } from '../rating.js'
import { requestErrText, runCodeText } from '../runerror.js'
import { ERROR_LIMIT, RESPONSE_LIMIT, siteLight } from '../runresult.js'
import { addSamples, byZone, clock, looksBlocked, CODES, nextAfter, overview, series, shownPlace, targetPlace, trend } from '../loadlive.js'
import { zoneLinesOption } from '../viewspec/charts.js'
import { LOCAL_ZONE, sourcesOf, zoneColors, zoneName } from '../zones.js'
import { Block, Light } from './ResultBlocks.jsx'
import EChart from './EChart.jsx'
import { usedText, usersText } from '../loadtest.js'
import LoadOffer from './LoadOffer.jsx'
import LoadMap from './LoadMap.jsx'
import LoadPhase from './LoadPhase.jsx'
import LoadWaiting from './LoadWaiting.jsx'
import { StopRun } from './RunsTable.jsx'
import { beyondSite } from '../site.js'
import PlacePicker, { placeName, useCities } from './PlacePicker.jsx'

const POLL_MS = 2000
const TREND_MS = 20 // nobody notices a smaller change of the response time
const OPEN = new Set(['queued', 'dispatched', 'running'])
const ARROWS = { up: 'bi-arrow-up-right', down: 'bi-arrow-down-right', same: 'bi-arrow-right' }

// Loads the live values of a run and keeps asking while it is open. Null = nothing (yet); a run without live values stays null.
function useLive(run) {
  const [live, setLive] = useState(null)
  useEffect(() => {
    setLive(null)
    if (!run) return undefined
    let timer = null
    let alive = true
    let state = null
    const ask = () => {
      api
        .loadLive(run, state ? nextAfter(state.samples, sourcesOf(state.params)) : -1)
        .then((r) => {
          if (!alive) return
          state = { ...r, samples: addSamples(state ? state.samples : [], r.samples) }
          setLive(state)
          if (OPEN.has(r.status)) timer = setTimeout(ask, POLL_MS)
        })
        .catch((e) => {
          // Unknown run or signed out: stop. Anything else may pass.
          if (alive && state && e.code !== 401) timer = setTimeout(ask, POLL_MS * 3)
        })
    }
    ask()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [run])
  return [live, setLive]
}

// What the light of a place means: the tested site, never our servers.
function SiteLight({ values }) {
  const { t } = useLang()
  const { state, key } = siteLight(values)
  return <Light state={state} label={t(key)} />
}

function Kpi({ label, value, before, now, state, least }) {
  const { t } = useLang()
  const dir = trend(now, before, least)
  return (
    <div className="sqa-part">
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-1">
        <span className="fw-semibold">{label}</span>
        {state && state !== 'unknown' && <Light state={state} />}
      </div>
      <div className="sqa-part-value">{value}</div>
      <span className="small sqa-muted">
        {dir && (
          <>
            <i className={'bi ' + ARROWS[dir]} aria-hidden="true"></i> {t('live.trend.' + dir)}
          </>
        )}
      </span>
    </div>
  )
}

function Codes({ zones, names, format }) {
  const { t } = useLang()
  const used = CODES.filter((c) => zones.some((z) => z.total.codes[c]))
  return (
    <>
      {zones
        .filter((z) => z.total.requests > 0)
        .map((z) => (
          <div key={z.zone} className="sqa-codes">
            <span>{names[z.zone]}</span>
            <div className="sqa-codes-bar" aria-hidden="true">
              {used
                .filter((c) => z.total.codes[c])
                .map((c) => (
                  <span
                    key={c}
                    className={`sqa-code sqa-code--${c}`}
                    style={{ flexGrow: z.total.codes[c] }}
                    title={`${t('live.code.' + c)}: ${format.count(z.total.codes[c])}`}
                  ></span>
                ))}
            </div>
          </div>
        ))}
      <ul className="list-inline small mb-0 mt-2">
        {used.map((c) => (
          <li key={c} className="list-inline-item me-3">
            <span className={`sqa-code-key sqa-code--${c}`} aria-hidden="true"></span>
            {t('live.code.' + c)}: {format.count(zones.reduce((n, z) => n + (z.total.codes[c] || 0), 0))}
          </li>
        ))}
      </ul>
    </>
  )
}

function ZoneTable({ zones, names, total, open, format }) {
  const { t } = useLang()
  const rated = (value, limit, text) => (
    <td className="text-nowrap">
      {value != null && <Light state={rate(value, limit)} compact />} {text(value)}
    </td>
  )
  const row = (v) => (
    <>
      <td>{format.count(open ? v.now.users : v.maxUsers)}</td>
      <td>{format.count(v.total.requests)}</td>
      <td>{format.rps(open ? v.now.rps : v.total.rps)}</td>
      {rated(open ? v.now.avg_ms : v.total.avg_ms, RESPONSE_LIMIT, format.ms)}
      {rated(open ? v.now.error_pct : v.total.error_pct, ERROR_LIMIT, format.pct)}
    </>
  )
  const colors = zoneColors(zones.map((z) => z.zone))
  return (
    <div className="table-responsive sqa-zones-scroll" role="region" aria-label={t('live.col.zone')} tabIndex={0}>
      <table className="sqa-table sqa-table--flush sqa-zones">
        <thead>
          <tr>
            {['zone', 'users', 'requests', 'rps', 'avg', 'errors', 'connect'].map((k) => (
              <th key={k} scope="col">
                {t('live.col.' + k)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {zones.map((z) => (
            <tr key={z.zone}>
              <th scope="row">
                <span className="sqa-zone-key" style={{ background: colors[z.zone] }} aria-hidden="true"></span>
                {names[z.zone]}
              </th>
              {row(z)}
              <td>{format.ms(z.connect_ms)}</td>
            </tr>
          ))}
          {zones.length > 1 && (
            <tr>
              <th scope="row">{t('live.all')}</th>
              {row({ ...total, maxUsers: zones.reduce((n, z) => n + z.maxUsers, 0) })}
              <td></td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

// The way from the own runner to the site. Nothing tells where the two are, so the map appears once the user set a place.
function OwnMap({ live, missing, cities, place, now, moving, picking, setPicking, saving, pick, error, format }) {
  const { t, lang } = useLang()
  const runner = live.runner_place
  const named = (p) => placeName(cities, p, lang)
  if (missing.length === 2 && !picking) {
    return setPicking ? (
      <button type="button" className="btn btn-link btn-sm p-0 d-print-none" onClick={() => setPicking('runner')}>
        <i className="bi bi-globe2" aria-hidden="true"></i> {t('place.ownStart')}
      </button>
    ) : null
  }
  return (
    <LoadMap
      moving={moving}
      onPick={picking && !saving ? pick : undefined}
      place={place.lat == null ? place : { ...place, name: named(place) }}
      alt={[t('live.mapAltOwn'), runner && t('live.runnerAt', { name: named(runner) }), usersText(t, now.users, format.count(now.users))]
        .filter(Boolean)
        .join('. ')}
      zones={runner ? [{ zone: LOCAL_ZONE, users: now.users, rps: now.rps, at: runner }] : []}
    >
      {runner && (
        <span className="d-block">
          <span className="sqa-zone-key" style={{ background: zoneColors([LOCAL_ZONE])[LOCAL_ZONE] }} aria-hidden="true"></span>
          {t('live.runnerAt', { name: named(runner) })}
        </span>
      )}
      {setPicking && !picking && (
        <span className="d-flex flex-wrap column-gap-3">
          {['runner', 'site'].map((w) => (
            <button key={w} type="button" className="btn btn-link btn-sm p-0 d-print-none" onClick={() => setPicking(w)}>
              {t(`place.${w}${missing.includes(w) ? 'Set' : 'Change'}`)}
            </button>
          ))}
        </span>
      )}
      {picking && (
        <PlacePicker
          key={picking}
          isSet={!missing.includes(picking)}
          busy={saving}
          label={t('place.search.' + picking)}
          clear={t('place.remove')}
          onPick={pick}
          onClose={() => setPicking('')}
        />
      )}
      {error && (
        <span className="d-block text-danger" role="alert">
          {error}
        </span>
      )}
    </LoadMap>
  )
}

// Live view of a load test: world map, current values with their trend, lines per zone, response codes and
// a table. Drawn from the values alone, so the same view shows a finished run.
// onPlace(place, of): saves where the site or the own runner is, null = estimate again or forget it; without it the
// places cannot be changed. onStop: ends the test, also while it still waits.
export function LoadLiveView({ live, onView, onPlace, onStop, onAnswered, onAgain }) {
  const { t, lang } = useLang()
  const { params } = live
  const zones = params.zones
  const open = OPEN.has(live.status)
  const samples = useMemo(() => byZone(live.samples, sourcesOf(params), open), [live.samples, params, open])
  const own = zones.includes(LOCAL_ZONE) // the dashboard's own runner: one place, set by the user, and no comparison of zones
  const [picking, setPicking] = useState('') // '', 'site' or 'runner'
  const [saving, setSaving] = useState(false)
  const [placeError, setPlaceError] = useState('')
  const cities = useCities(!!(live.place || live.found_place || (own && live.runner_place)))
  const missing = own ? ['runner', 'site'].filter((w) => !live[w === 'site' ? 'place' : 'runner_place']) : []
  const pick = (place) => {
    setSaving(true)
    setPlaceError('')
    onPlace(place, picking)
      .then(() => setPicking(place && own ? missing.find((w) => w !== picking) || '' : ''))
      .catch((e) => setPlaceError(requestErrText(t, e && e.message)))
      .finally(() => setSaving(false))
  }
  const model = useMemo(() => {
    const o = overview(samples, zones)
    return { ...o, lines: series(samples, zones), place: targetPlace(o.zones) }
  }, [samples, zones])
  const number = (v, digits = 0) => Number(v).toLocaleString(localeFor(lang), { maximumFractionDigits: digits })
  const format = {
    count: (v) => number(v),
    rps: (v) => number(v, v < 100 ? 1 : 0),
    pct: (v) => (v == null ? '—' : number(v, 1) + ' %'),
    ms: (v) => (v == null ? '—' : v >= 1000 ? number(v / 1000, 1) + ' s' : number(v) + ' ms'),
  }
  const at = samples.length ? samples[samples.length - 1].t : 0
  const { now, before, total } = model
  const place = own ? (live.place ? { kind: 'set', ...live.place } : { kind: '' }) : shownPlace(live.place, live.found_place, model.place, model.zones)
  const phase = !open
    ? live.status === 'succeeded'
      ? 'done'
      : live.error_code === 'cancelled'
        ? 'cancelled'
        : 'stopped'
    : live.cancelling
      ? 'cancelling'
      : live.status === 'queued'
        ? 'waiting'
        : !samples.length
          ? 'starting'
          : at >= params.duration
            ? 'saving'
            : 'running'
  const began = phase !== 'waiting' && phase !== 'starting'
  const names = Object.fromEntries(
    zones.map((z) => {
      const n = (params.sources || {})[z]
      return [z, n ? t('live.sources', { zone: zoneName(t, z), n }) : zoneName(t, z)]
    }),
  )
  const colors = zoneColors(zones)
  const line = (key, unit) =>
    zoneLinesOption(model.lines[key], {
      names,
      colors,
      unit,
      duration: params.duration,
      clock,
      number: (v) => number(v, 1),
      stacked: key === 'users',
      atLeast: key === 'errors' ? ERROR_LIMIT.poor : 1,
      ceiling: key === 'errors' ? 100 : undefined,
    })
  // The curve in words: where it stands and its highest value, per zone.
  const describe = (key, unit) =>
    `${t('live.col.' + key)}: ` +
    zones
      .map((z) => {
        const values = model.lines[key][z].map(([, v]) => v).filter((v) => v != null)
        if (!values.length) return `${names[z]} —`
        return t('live.lineAlt', { zone: names[z], last: number(values[values.length - 1], 1) + unit, max: number(Math.max(...values), 1) + unit })
      })
      .join('; ')
  const charts = [
    ['users', ''],
    ['rps', '/s'],
    ['avg', ' ms'],
    ['errors', ' %'],
  ]

  return (
    <section className="sqa-live mb-3" aria-label={t('live.title')}>
      <Block title={t('live.title')}>
        <div className="mb-3" data-part="live-target">
          <h2 className="h4 mb-0 text-break">{live.target}</h2>
          <div className="sqa-muted text-break">
            {live.tested && (live.tested.name ? t('live.saved', { name: live.tested.name }) : beyondSite(live.tested.target))}
          </div>
        </div>
        {open ? (
          <LoadPhase live={live} phase={phase} own={own} at={at} pays={!own && live.minutes !== 0}>
            {onStop && <StopRun strong free={!own && !began} onStop={onStop} stopping={live.cancelling} />}
          </LoadPhase>
        ) : (
          <div className="d-flex flex-wrap align-items-center gap-2 mb-1" role="status">
            <strong>
              {phase === 'cancelled' && at > 0
                ? t('end.stoppedOf', { at: clock(Math.min(at, params.duration)), of: clock(params.duration) })
                : t('live.phase.' + phase)}
            </strong>
            {samples.length > 0 && phase !== 'cancelled' && (
              <span className="sqa-muted">{t('live.time', { at: clock(Math.min(at, params.duration)), of: clock(params.duration) })}</span>
            )}
            {onView && (
              <button type="button" className="btn btn-sm btn-outline-primary ms-auto" onClick={onView}>
                {t('trig.viewResult')}
              </button>
            )}
            {onAgain && (
              <button type="button" className={'btn btn-sm btn-outline-secondary' + (onView ? '' : ' ms-auto')} onClick={onAgain}>
                <i className="bi bi-arrow-repeat" aria-hidden="true"></i> {t('again.start')}
              </button>
            )}
          </div>
        )}
        {!open && live.error_code && phase !== 'cancelled' && <p className="mb-1">{runCodeText(t, live.error_code)}</p>}
        {!open && !own && live.minutes != null && (
          <p className="mb-1" data-part="live-used">
            {usedText(t, live.minutes)}
          </p>
        )}
        {open && live.offer && <LoadOffer live={live} onStop={onStop} onAnswered={onAnswered} />}
        {open && model.zones.some((z) => looksBlocked(z.total.codes, z.total.requests)) && (
          <div className="alert alert-warning small py-2 mb-2" role="alert">
            <strong>{t('load.a.blocked')}.</strong> {t('load.a.blockedWhy')} {t('load.a.blockedTodo')}
          </div>
        )}
        {!open && (
          <div
            className="progress sqa-live-progress mb-3"
            role="progressbar"
            aria-label={t('load.duration')}
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow={Math.min(100, Math.round((100 * at) / params.duration))}
          >
            <div className="progress-bar" style={{ width: Math.min(100, (100 * at) / params.duration) + '%' }}></div>
          </div>
        )}
        {!own && !began && <LoadWaiting live={live} starting={phase === 'starting'} />}
        {!own && began && (
          <div className="sqa-live-zones">
            {model.zones.map((z) => (
              <div key={z.zone} className="sqa-live-zone">
                <div className="d-flex flex-wrap justify-content-between gap-1">
                  <strong>
                    <span className="sqa-zone-key" style={{ background: colors[z.zone] }} aria-hidden="true"></span>
                    {names[z.zone]}
                  </strong>
                  {z.total.requests > 0 && <SiteLight values={open && z.now.requests ? z.now : z.total} />}
                </div>
                <span className="small sqa-muted">
                  {z.own.length
                    ? t('live.placeValues', {
                        users: usersText(t, open ? z.now.users : z.maxUsers, format.count(open ? z.now.users : z.maxUsers)),
                        rps: format.rps(open ? z.now.rps : z.total.rps),
                        ms: format.ms(open ? z.now.avg_ms : z.total.avg_ms),
                      })
                    : t(open ? 'live.waiting' : 'live.noData')}
                </span>
              </div>
            ))}
          </div>
        )}
        {!own && samples.length > 0 && (
          <p className="small sqa-muted">
            {t('live.siteHint', { good: RESPONSE_LIMIT.good / 1000, poor: RESPONSE_LIMIT.poor / 1000, few: ERROR_LIMIT.good, many: ERROR_LIMIT.poor })}
          </p>
        )}
        {!own && (
          <LoadMap
            moving={phase === 'running'}
            onPick={picking && !saving ? pick : undefined}
            place={place.lat == null ? place : { ...place, name: placeName(cities, place, lang) }}
            zones={model.zones.map((z) => ({ zone: z.zone, users: open ? z.now.users : z.maxUsers, rps: z.now.rps, sources: (params.sources || {})[z.zone] }))}
          >
            {onPlace && !picking && (
              <button type="button" className="btn btn-link btn-sm p-0 d-print-none" onClick={() => setPicking('site')}>
                {t('place.change')}
              </button>
            )}
            {picking && <PlacePicker isSet={!!live.place} busy={saving} onPick={pick} onClose={() => setPicking('')} />}
            {placeError && (
              <span className="d-block text-danger" role="alert">
                {placeError}
              </span>
            )}
          </LoadMap>
        )}
        {own && (
          <OwnMap
            live={live}
            missing={missing}
            cities={cities}
            place={place}
            now={open ? now : { ...now, users: model.zones[0]?.maxUsers || 0 }}
            moving={phase === 'running'}
            picking={picking}
            setPicking={onPlace && setPicking}
            saving={saving}
            pick={pick}
            error={placeError}
            format={format}
          />
        )}
      </Block>

      {samples.length > 0 && (
        <>
          {open && (
            <Block title={t('live.now')} hint={t('live.nowHint')}>
              <div className="sqa-parts sqa-live-now">
                <Kpi label={t('live.col.users')} value={format.count(now.users)} now={now.users} before={before && before.users} />
                <Kpi label={t('live.col.rps')} value={format.rps(now.rps)} now={now.rps} before={before && before.rps} />
                <Kpi
                  label={t('live.col.avg')}
                  value={format.ms(now.avg_ms)}
                  now={now.avg_ms}
                  before={before && before.avg_ms}
                  least={TREND_MS}
                  state={rate(now.avg_ms, RESPONSE_LIMIT)}
                />
                <Kpi
                  label={t('live.col.errors')}
                  value={format.pct(now.error_pct)}
                  now={now.error_pct}
                  before={before && before.error_pct}
                  state={rate(now.error_pct, ERROR_LIMIT)}
                />
              </div>
            </Block>
          )}
          <Block title={t(own ? 'live.linesOwn' : 'live.lines')} hint={t('live.linesHint')}>
            {!own && (
              <ul className="list-inline small mb-2">
                {zones.map((z) => (
                  <li key={z} className="list-inline-item me-3">
                    <span className="sqa-zone-key" style={{ background: colors[z] }} aria-hidden="true"></span>
                    {names[z]}
                  </li>
                ))}
              </ul>
            )}
            <div className="sqa-live-charts">
              {charts.map(([key, unit]) => (
                <div key={key}>
                  <h3 className="h6 small mb-1">
                    {t(key === 'users' && !own ? 'live.usersStacked' : 'live.col.' + key)}
                    {unit.trim() && unit !== '/s' && ` (${unit.trim()})`}
                  </h3>
                  <EChart title={describe(key, unit)} option={line(key, unit)} height={190} />
                </div>
              ))}
            </div>
          </Block>
          <Block title={t('live.codes')} hint={t('live.sinceStart')}>
            <Codes zones={model.zones} names={names} format={format} />
          </Block>
          <Block title={t('live.table')} hint={t(open ? 'live.tableHint' : 'live.tableHintDone')}>
            <ZoneTable zones={model.zones} names={names} total={{ now, total }} open={open} format={format} />
          </Block>
        </>
      )}
    </section>
  )
}

// hideEmpty: a finished run without live values shows nothing.
export default function LoadLive({ run, onView, onStop, onAgain, hideEmpty = false, readOnly = false }) {
  const [live, setLive] = useLive(run)
  if (!live || (hideEmpty && !live.samples.length)) return null
  const onPlace = (place, of) => api.loadPlace(run, place, of).then(() => setLive((l) => ({ ...l, [of === 'runner' ? 'runner_place' : 'place']: place })))
  const stop =
    onStop &&
    (() => {
      const mark = (cancelling) => setLive((l) => l && { ...l, cancelling })
      mark(true)
      onStop(run).then((ok) => {
        if (!ok) mark(false)
      })
    })
  return (
    <LoadLiveView
      live={live}
      onStop={stop}
      onAnswered={() => setLive((l) => ({ ...l, offer: null }))}
      onAgain={onAgain}
      onView={onView}
      onPlace={readOnly ? undefined : onPlace}
    />
  )
}
