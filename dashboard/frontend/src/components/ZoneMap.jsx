import { useLang } from '../i18n.js'
import { mostSources, sourcesIn, zoneUsable } from '../loadtest.js'
import { WORLD } from '../worldmap.js'
import { nameSpots, onMap, spread } from '../zonemap.js'
import { pointOf, zoneColors, whereIs, zoneName } from '../zones.js'
import MapFrame from './MapFrame.jsx'

// Around Europe on the world map.
const [LEFT, TOP] = [WORLD.project(-11, 50)[0], WORLD.project(0, 71)[1]]
const FRAME = { x: LEFT, y: TOP, width: WORLD.project(40, 50)[0] - LEFT, height: WORLD.project(0, 35)[1] - TOP }

const SPREAD = 2.5 // zoomed in this far, the zones of Europe have room on the world map too

// The zones on the map of Europe or the world, a click chooses or leaves one. For the mouse and touch only: the list below it does the same
// and is what the keyboard and screen readers use. canPick(zone): there is room for it. Names only for the chosen ones, the others
// show theirs at once under the mouse, after a tap or while the list has the focus there (named). onEurope(bool): switch between Europe and the
// world. On the whole world map the zones of Europe are too close together, so those not chosen are only small dots in the frame.
export default function ZoneMap({ choice, form, onToggle, canPick, europe, onEurope, named }) {
  const { t } = useLang()
  const colors = zoneColors(form.zones)
  const label = (z) => zoneName(t, z) + (mostSources(choice, z) > 1 && form.zones.includes(z) ? ` × ${sourcesIn(form, z)}` : '')
  const draw = ({ map, k, zoom, tip }) => {
    const { small, marks } = onMap(
      choice.zones.map((z) => z.zone),
      form.zones,
      europe || zoom >= SPREAD,
    )
    const points = spread(marks, k, map)
    const shown = choice.zones.filter((z) => points[z.zone]).sort((a, b) => form.zones.includes(a.zone) - form.zones.includes(b.zone)) // the chosen ones on top
    const spots = nameSpots(points, Object.fromEntries(form.zones.map((z) => [z, label(z)])), k, map)
    return (
      <>
        <path className="sqa-map-land" d={map.land} />
        {europe ? (
          <>
            <path className="sqa-zonemap-home" d={map.home} />
            <path className="sqa-zonemap-border" d={map.borders} />
          </>
        ) : (
          onEurope &&
          zoom < SPREAD && (
            <>
              {small.map((z) => (
                <circle key={z} className="sqa-zonemap-dot" cx={pointOf(z)[0]} cy={pointOf(z)[1]} r={3 * k} />
              ))}
              <rect className="sqa-zonemap-frame" {...FRAME} rx="8" onClick={() => onEurope(true)} {...tip(t('trig.mapZoom'))} />
            </>
          )
        )}
        {shown.map(({ zone }) => {
          const [x, y] = points[zone]
          const on = form.zones.includes(zone)
          const usable = on || canPick(zone)
          const n = on ? Math.min(5, Math.max(1, sourcesIn(form, zone) || 1)) : 0
          return (
            <g
              key={zone}
              data-zone={zone}
              {...tip(zoneName(t, zone) + (usable || zoneUsable(choice.zones.find((z) => z.zone === zone)) ? '' : '\n' + t('trig.loadZoneAway')))}
              className={'sqa-zonemap-zone' + (on ? ' on' : '') + (usable ? '' : ' away')}
              style={{ color: colors[zone] || 'var(--tb-muted)' }}
              transform={`translate(${x},${y}) scale(${k})`}
              onClick={usable ? () => onToggle(zone) : undefined}
            >
              <circle r="22" fill="transparent" />
              {on && <circle r="26" fill="currentColor" fillOpacity="0.2" />}
              {n > 1 &&
                Array.from({ length: n }, (_, i) => {
                  const a = (i / n) * 2 * Math.PI - Math.PI / 2
                  return <circle key={i} className="sqa-map-ring" cx={26 * Math.cos(a)} cy={26 * Math.sin(a)} r="6" fill="currentColor" />
                })}
              <circle className="sqa-zonemap-point" r="12" />
              {on && <path className="sqa-zonemap-tick" d="M-5,0L-1.5,4L5.5,-4" />}
              {on && (
                <text x={spots[zone][0]} y={spots[zone][1]} textAnchor={spots[zone][2]}>
                  {label(zone)}
                </text>
              )}
            </g>
          )
        })}
      </>
    )
  }
  return (
    <MapFrame
      className="sqa-zonemap"
      europe={europe}
      onEurope={onEurope}
      named={named}
      focus={whereIs(form.zones[0])}
      label={t(europe ? 'trig.mapAltEurope' : 'trig.mapAlt', { zones: form.zones.map(label).join(', ') || '–' })}
    >
      {draw}
    </MapFrame>
  )
}
