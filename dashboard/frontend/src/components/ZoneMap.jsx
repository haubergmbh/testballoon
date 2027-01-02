import { useLang } from '../i18n.js'
import { mostSources, sourcesIn } from '../loadtest.js'
import { useMedia } from '../usemedia.js'
import { LAND, MAP_VIEW } from '../worldmap.js'
import { nameSpots, spread } from '../zonemap.js'
import { zoneColors, zoneName } from '../zones.js'

// The zones on the world map, a click chooses or leaves one. For the mouse and touch only: the list below it does the same
// and is what the keyboard and screen readers use. canPick(zone): there is room for it. Names only for the chosen ones, the others as a tooltip.
export default function ZoneMap({ choice, form, onToggle, canPick }) {
  const { t } = useLang()
  const k = useMedia('(max-width: 575.98px)') ? 1.8 : 1 // the map shrinks on a phone, its marks must not
  const colors = zoneColors(form.zones)
  const points = spread(
    choice.zones.map((z) => z.zone),
    k,
  )
  const shown = choice.zones.filter((z) => points[z.zone]).sort((a, b) => form.zones.includes(a.zone) - form.zones.includes(b.zone)) // the chosen ones on top
  const label = (z) => zoneName(t, z) + (mostSources(choice, z) > 1 && form.zones.includes(z) ? ` × ${sourcesIn(form, z)}` : '')
  const spots = nameSpots(points, Object.fromEntries(form.zones.map((z) => [z, label(z)])), k)
  return (
    <svg
      className="sqa-map sqa-zonemap mb-2"
      viewBox={MAP_VIEW.join(' ')}
      role="img"
      aria-label={t('trig.mapAlt', { zones: form.zones.map(label).join(', ') || '–' })}
    >
      <path className="sqa-map-land" d={LAND} />
      {shown.map(({ zone }) => {
        const [x, y] = points[zone]
        const on = form.zones.includes(zone)
        const usable = on || canPick(zone)
        const n = on ? Math.min(5, Math.max(1, sourcesIn(form, zone) || 1)) : 0
        return (
          <g
            key={zone}
            className={'sqa-zonemap-zone' + (on ? ' on' : '') + (usable ? '' : ' away')}
            style={{ color: colors[zone] || 'var(--tb-muted)' }}
            transform={`translate(${x},${y}) scale(${k})`}
            onClick={usable ? () => onToggle(zone) : undefined}
          >
            <title>{zoneName(t, zone)}</title>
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
    </svg>
  )
}
