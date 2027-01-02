import { useState } from 'react'
import { useLang } from '../i18n.js'
import { DB_IP_URL } from '../links.js'
import { usersText } from '../loadtest.js'
import { whereIs, zoneColors, zoneName } from '../zones.js'
import { useMedia } from '../usemedia.js'
import { EUROPE } from '../europemap.js'
import { onView } from '../mapview.js'
import { WORLD } from '../worldmap.js'
import MapFrame from './MapFrame.jsx'

const MAX_DOTS = 14
const FLIGHT_S = 2.4
const NEAR = 14 // map units: a zone this close to the target has no way to draw
const SHORT = 60
const DOTS_SHORT = 4
const MAX_LINES = 5 // of one zone, more are not told apart

// One way per source, fanned out sideways around the usual arc.
function arcs([x1, y1], [x2, y2], count) {
  const way = Math.hypot(x2 - x1, y2 - y1)
  const lift = Math.min(150, way * 0.32)
  const gap = Math.min(30, way * 0.2)
  const n = Math.min(MAX_LINES, Math.max(1, count || 1))
  return Array.from({ length: n }, (_, i) => {
    const side = ((i - (n - 1) / 2) * gap) / way
    return `M${x1},${y1}Q${(x1 + x2) / 2 - (y2 - y1) * side},${(y1 + y2) / 2 - lift + (x2 - x1) * side} ${x2},${y2}`
  })
}

// More requests per second = more dots. Grows slowly, so 5 and 500 requests per second both stay readable.
export function dotCount(rps) {
  return rps > 0 ? Math.min(MAX_DOTS, Math.max(1, Math.round(2.2 * Math.log2(1 + rps)))) : 0
}

// zones: [{ zone, users, rps, sources?, at? }], at: { lat, lon } of the own runner, which has no fixed point. place: loadlive.js shownPlace(), with lat/lon also a name. moving: false = the
// test is over. alt: other description than for zones. onPick: the map is clickable and reports { lat, lon }. children: actions below the map.
export default function LoadMap({ alt, zones, place, moving, onPick, children }) {
  const { t, lang } = useLang()
  const colors = zoneColors(zones.map((z) => z.zone))
  const reduced = useMedia('(prefers-reduced-motion: reduce)')
  const animate = moving && !reduced
  const sites = zones.map((z) => ({ ...z, geo: z.at || whereIs(z.zone) })).filter((z) => z.geo)
  const goal = place.lat != null ? place : place.kind === 'near' ? whereIs(place.zone) : null
  const inside = (p) => onView(EUROPE.view, EUROPE.project(p.lon, p.lat))
  const near = sites.length > 0 && [...sites.map((z) => z.geo), goal].every((p) => !p || inside(p))
  const [chosen, setChosen] = useState(null) // null = Europe when everything is there
  const europe = chosen ?? near
  const away = europe ? sites.filter((z) => !inside(z.geo)) : []
  const about = (z) =>
    [zoneName(t, z.zone), usersText(t, z.users), z.rps > 0 && t('map.rps', { n: z.rps.toLocaleString(lang, { maximumFractionDigits: 1 }) })]
      .filter(Boolean)
      .join('\n')
  const draw = ({ map, k, tip }) => {
    const target = goal && map.project(goal.lon, goal.lat)
    const drawn = sites.filter((z) => !away.includes(z)).map((z) => ({ ...z, at: map.project(z.geo.lon, z.geo.lat) }))
    return (
      <>
        <path className="sqa-map-land" d={map.land} />
        {map.borders && <path className="sqa-zonemap-border" d={map.borders} />}
        {drawn.map((z) => {
          const { at } = z
          const color = colors[z.zone]
          const r = k * (9 + Math.min(20, Math.sqrt(z.users) * 1.6))
          const way = target ? Math.hypot(at[0] - target[0], at[1] - target[1]) : 0
          const lines = way > NEAR ? arcs(at, target, z.sources) : []
          const dots = animate && lines.length && z.rps > 0 ? Math.max(lines.length, Math.min(dotCount(z.rps), way < SHORT ? DOTS_SHORT : MAX_DOTS)) : 0
          return (
            <g key={z.zone}>
              {lines.map((d) => (
                <path key={d} className="sqa-map-arc" d={d} stroke={color} />
              ))}
              {Array.from({ length: dots }, (_, i) => (
                <circle key={`${dots}-${i}`} r={4 * k} fill={color} className="sqa-map-dot">
                  <animateMotion
                    dur={`${FLIGHT_S}s`}
                    begin={`-${((i / dots) * FLIGHT_S).toFixed(2)}s`}
                    repeatCount="indefinite"
                    path={lines[i % lines.length]}
                  />
                </circle>
              ))}
              {animate && z.rps > 0 && (
                <circle cx={at[0]} cy={at[1]} r={r} fill="none" stroke={color} strokeWidth="2" className="sqa-map-wave">
                  <animate attributeName="r" from={r} to={r + 26 * k} dur="2s" repeatCount="indefinite" />
                  <animate attributeName="opacity" from="0.7" to="0" dur="2s" repeatCount="indefinite" />
                </circle>
              )}
              <g {...tip(about(z))}>
                <circle cx={at[0]} cy={at[1]} r={Math.max(r, 20 * k)} fill="transparent" />
                <circle cx={at[0]} cy={at[1]} r={r} fill={color} fillOpacity="0.3" />
                <circle cx={at[0]} cy={at[1]} r={7 * k} fill={color} className="sqa-map-ring" />
              </g>
            </g>
          )
        })}
        {target && <path className="sqa-map-target" d="M0,-11L11,0L0,11L-11,0Z" transform={`translate(${target[0]},${target[1]}) scale(${k})`} />}
      </>
    )
  }
  return (
    <figure className="mb-0">
      <MapFrame
        className={'sqa-loadmap' + (onPick ? ' sqa-map--pick' : '')}
        europe={europe}
        onEurope={setChosen}
        focus={goal || sites[0]?.geo}
        onClick={onPick && ((point) => point && onPick(point))}
        label={
          alt || t(europe ? 'live.mapAltEurope' : 'live.mapAlt', { zones: sites.map((z) => `${zoneName(t, z.zone)}: ${usersText(t, z.users)}`).join(', ') })
        }
      >
        {draw}
      </MapFrame>
      <figcaption className="small sqa-muted">
        {away.length > 0 && <span className="d-block">{t('trig.mapAway', { zones: away.map((z) => zoneName(t, z.zone)).join(', ') })}</span>}
        {place.kind && (
          <span className="d-block">
            {goal && <span className="sqa-map-key" aria-hidden="true"></span>}
            {t('live.place.' + place.kind, { zone: place.zone ? zoneName(t, place.zone) : '', name: place.name })}
            {place.kind === 'found' && (
              <>
                {' '}
                (
                <a href={DB_IP_URL} target="_blank" rel="noopener">
                  IP Geolocation by DB-IP
                </a>
                )
              </>
            )}
          </span>
        )}
        {children}
        {goal && sites.some((z) => z.sources > 1) && <span className="d-block">{t('live.mapLines', { n: MAX_LINES })}</span>}
        <span className="d-block">{t(goal && animate ? 'live.mapDots' : 'live.mapHint')}</span>
      </figcaption>
    </figure>
  )
}
