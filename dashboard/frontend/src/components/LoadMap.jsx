import { useLang } from '../i18n.js'
import { DB_IP_URL } from '../links.js'
import { usersText } from '../loadtest.js'
import { zoneColors, zoneName } from '../zones.js'
import { useMedia } from '../usemedia.js'
import { LAND, MAP_VIEW, project, unproject, ZONE_POINTS } from '../worldmap.js'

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
  const { t } = useLang()
  const colors = zoneColors(zones.map((z) => z.zone))
  const reduced = useMedia('(prefers-reduced-motion: reduce)')
  const k = useMedia('(max-width: 575.98px)') ? 1.8 : 1 // the map shrinks on a phone, its marks must not
  const animate = moving && !reduced
  const target = place.lat != null ? project(place.lon, place.lat) : place.kind === 'near' ? ZONE_POINTS[place.zone] : null
  const pick = (e) => {
    const at = new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.getScreenCTM().inverse())
    const point = unproject(at.x, at.y)
    if (point) onPick(point)
  }
  const drawn = zones
    .map((z) => ({ ...z, at: z.at ? project(z.at.lon, z.at.lat) : Object.hasOwn(ZONE_POINTS, z.zone) ? ZONE_POINTS[z.zone] : null }))
    .filter((z) => z.at)
  return (
    <figure className="mb-0">
      <svg
        className={'sqa-map' + (onPick ? ' sqa-map--pick' : '')}
        onClick={onPick ? pick : undefined}
        viewBox={MAP_VIEW.join(' ')}
        role="img"
        aria-label={alt || t('live.mapAlt', { zones: drawn.map((z) => `${zoneName(t, z.zone)}: ${usersText(t, z.users)}`).join(', ') })}
      >
        <path className="sqa-map-land" d={LAND} />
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
                <circle cx={at[0]} cy={at[1]} r={r} fill="none" stroke={color} strokeWidth="2">
                  <animate attributeName="r" from={r} to={r + 26 * k} dur="2s" repeatCount="indefinite" />
                  <animate attributeName="opacity" from="0.7" to="0" dur="2s" repeatCount="indefinite" />
                </circle>
              )}
              <circle cx={at[0]} cy={at[1]} r={r} fill={color} fillOpacity="0.22" />
              <circle cx={at[0]} cy={at[1]} r={7 * k} fill={color} className="sqa-map-ring" />
            </g>
          )
        })}
        {target && <path className="sqa-map-target" d="M0,-11L11,0L0,11L-11,0Z" transform={`translate(${target[0]},${target[1]}) scale(${k})`} />}
      </svg>
      <figcaption className="small sqa-muted">
        {place.kind && (
          <span className="d-block">
            {target && <span className="sqa-map-key" aria-hidden="true"></span>}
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
        {target && drawn.some((z) => z.sources > 1) && <span className="d-block">{t('live.mapLines', { n: MAX_LINES })}</span>}
        <span className="d-block">{t(target && animate ? 'live.mapDots' : 'live.mapHint')}</span>
      </figcaption>
    </figure>
  )
}
