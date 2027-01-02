import { useState } from 'react'
import { useLang } from '../i18n.js'
import { cloudSources, isSmall, mostSources, roomIn, sourceCount, sourcesIn, sourcesNeeded, USERS_PER_SOURCE, zoneUsable } from '../loadtest.js'
import { inEurope } from '../zonemap.js'
import { cloudName, countryName, LEVELS, levelOf, zoneColors, zoneFits, zoneName } from '../zones.js'
import { FieldLabel } from './Help.jsx'
import ZoneMap from './ZoneMap.jsx'

// Step "locations" of a load test: a click on the map (Europe or the world) or on a tile below it chooses a zone with one source;
// the tile of a chosen zone has the number of its sources. The tiles can be searched.
// choice: what the engine offers (api.loadZones). onChange(key, value) changes zones, sources or free. planKind: of the saved test.
export default function ZoneChoice({ choice, form, errors, onChange, planKind }) {
  const { t } = useLang()
  const { zones, free, max_sources: total } = choice
  const most = Math.max(1, ...zones.map((z) => mostSources(choice, z.zone)))
  const count = sourceCount(form)
  const [closed, setClosed] = useState([])
  const [query, setQuery] = useState('')
  const [named, setNamed] = useState('') // the zone the keyboard is at, the map shows its name
  const some = zones.some((z) => inEurope(z.zone))
  const all = zones.some((z) => !inEurope(z.zone))
  const away = form.zones.filter((z) => !inEurope(z))
  const [europe, setEurope] = useState(some && !away.length)
  const toggle = (zone) => {
    onChange('sources', { ...form.sources, [zone]: 1 }) // a zone always begins with one source
    onChange(
      'zones',
      zones.map((z) => z.zone).filter((z) => (z === zone) !== form.zones.includes(z)),
    )
  }
  const maxZones = choice.max_zones || 3
  const colors = zoneColors(form.zones)
  const canPick = (zone) => zoneUsable(zones.find((z) => z.zone === zone)) && form.zones.length < maxZones && roomIn(form, choice, zone) > 0
  const levels = LEVELS.map((level) => ({ level, own: zones.filter((z) => levelOf(z.zone) === level && zoneFits(t, z.zone, query.trim())) })).filter(
    (l) => l.own.length,
  )
  const grouped = new Set(zones.map((z) => levelOf(z.zone))).size > 1
  const full = Object.keys(choice.providers || {}).filter((c) => count && cloudSources(form, c) >= choice.providers[c])
  const problem = [
    ['zones', 'trig.loadPickZone'],
    ['manyZones', 'run.err.many_zones'],
    ['sources', 'trig.sourcesRange'],
    ['cloud', 'run.err.many_sources'],
    ['fewUsers', 'run.err.few_users'],
    ['manyUsers', 'trig.needSources'],
  ].find(([k]) => errors.includes(k))
  const tile = (z) => {
    const { zone } = z
    const on = form.zones.includes(zone)
    const name = zoneName(t, zone)
    const n = sourcesIn(form, zone)
    const max = mostSources(choice, zone)
    const step = (by, label, icon, blocked) => (
      <button
        type="button"
        className="btn btn-outline-secondary btn-sm"
        aria-label={t(label, { zone: name })}
        disabled={blocked}
        onClick={() => onChange('sources', { ...form.sources, [zone]: n + by })}
      >
        <i className={'bi bi-' + icon} aria-hidden="true" />
      </button>
    )
    return (
      <div
        key={zone}
        className={'sqa-zonetile' + (on ? ' on' : '')}
        style={on ? { '--zone': colors[zone] } : undefined}
        onMouseEnter={() => setNamed(zone)}
        onMouseLeave={() => setNamed('')}
      >
        <input
          id={'load-zone-' + zone}
          type="checkbox"
          className="form-check-input"
          disabled={!on && !canPick(zone)}
          checked={on}
          onChange={() => toggle(zone)}
          onFocus={(e) => e.target.matches(':focus-visible') && setNamed(zone)}
          onBlur={() => setNamed('')}
        />
        <label htmlFor={'load-zone-' + zone}>
          <span>{name}</span>
          {countryName(zone) && <span className="d-block small sqa-muted">{countryName(zone)}</span>}
          {!zoneUsable(z) && <span className="d-block small sqa-muted"> {t('trig.loadZoneAway')}</span>}
        </label>
        {on && max > 1 && (
          <div className="sqa-stepper" role="group" aria-label={t('trig.sourcesIn', { zone: name })}>
            {step(-1, 'trig.sourceLess', 'dash-lg', n <= 1)}
            <output aria-live="polite">{t(n === 1 ? 'trig.source1' : 'trig.sourceN', { n })}</output>
            {step(1, 'trig.sourceMore', 'plus-lg', n >= max || roomIn(form, choice, zone) <= 0)}
          </div>
        )}
      </div>
    )
  }
  return (
    <fieldset aria-labelledby="load-zones">
      <FieldLabel id="load-zones" className="small" help={t(most > 1 ? 'help.load.sources' : 'help.load.zones')}>
        {t('trig.loadZones')}
      </FieldLabel>
      <ZoneMap choice={choice} form={form} onToggle={toggle} canPick={canPick} europe={europe} onEurope={some && all ? setEurope : undefined} named={named} />
      {europe && away.length > 0 && <p className="small sqa-muted mb-2">{t('trig.mapAway', { zones: away.map((z) => zoneName(t, z)).join(', ') })}</p>}
      <input
        type="search"
        className="form-control mb-2"
        value={query}
        autoComplete="off"
        aria-label={t('trig.zoneSearch')}
        placeholder={t('trig.zoneSearchHint')}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
      />
      <div role="status">{!levels.length && <p className="small sqa-muted">{t('trig.zoneSearchNone')}</p>}</div>
      {levels.map(({ level, own }) => (
        <div key={level} className="sqa-zonetiles" role="group" aria-labelledby={grouped ? 'load-level-' + level : undefined}>
          {grouped && (
            <button
              type="button"
              className="sqa-zonelist-head small"
              aria-expanded={!!query || !closed.includes(level)}
              onClick={() => setClosed((c) => (c.includes(level) ? c.filter((l) => l !== level) : [...c, level]))}
            >
              <i className={'bi bi-chevron-' + (closed.includes(level) && !query ? 'right' : 'down')} aria-hidden="true" />
              <strong id={'load-level-' + level}>{t('trig.level.' + level)}</strong>
            </button>
          )}
          {(!grouped || query || !closed.includes(level)) && own.map((z) => tile(z))}
        </div>
      ))}
      {full.map((cloud) => (
        <p key={cloud} className="small sqa-muted mb-2">
          {t('trig.cloudFull', { cloud: cloudName(t, cloud), most: choice.providers[cloud] })}
        </p>
      ))}
      <p className="small sqa-muted mt-3 mb-2">{t('trig.zoneData')}</p>
      <p className="small sqa-muted mb-2">
        {t('trig.loadLimits', { zones: maxZones, most, users: USERS_PER_SOURCE })}
        {total < maxZones * most && ' ' + t('trig.loadTotal', { total })}
      </p>
      {problem ? (
        <div className="small text-danger" role="alert">
          {t(problem[1], { most, total, users: form.threads, need: sourcesNeeded(form.threads), each: USERS_PER_SOURCE })}
        </div>
      ) : (
        <>
          {count > 1 && (
            <p className="small sqa-muted mb-2">
              {t('trig.loadSplit', { users: form.threads, sources: count, each: Math.floor(Number(form.threads) / count) })}
            </p>
          )}
          {isSmall(form, free, planKind) && (
            <div className="form-check mb-2">
              <input id="load-free" type="checkbox" className="form-check-input" checked={form.free} onChange={(e) => onChange('free', e.target.checked)} />
              <label className="form-check-label" htmlFor="load-free">
                {t('trig.loadFree')}
              </label>
              <div className="small sqa-muted">{t('trig.loadFreeHint', free)}</div>
            </div>
          )}
        </>
      )}
    </fieldset>
  )
}
