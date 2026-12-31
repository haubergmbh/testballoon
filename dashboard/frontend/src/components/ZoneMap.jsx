import { useLang } from '../i18n.js'
import { mostSources, sourcesIn } from '../loadtest.js'
import { useMedia } from '../usemedia.js'
import { LAND, MAP_VIEW, ZONE_POINTS } from '../worldmap.js'
import { zoneColors, zoneName } from '../zones.js'

// Where the name goes: [x, y, anchor], below the point unless it would cover another zone there.
const BELOW = [0, 56, 'middle']
const LABELS = { nbg1: [40, 8, 'start'], bfra: [-40, 8, 'end'], bmad: [-34, 14, 'end'], bsto: [0, -38, 'middle'] }
const ASIDE = { bfra: [-34, -14], bsto: [6, -22] } // drawn beside their place, else they would cover Nuremberg

// The zones on the world map, a click chooses or leaves one. For the mouse and touch only: the list below it does the same
// and is what the keyboard and screen readers use. canPick(zone): there is room for it. Names only for the chosen ones, the others as a tooltip.
export default function ZoneMap({ choice, form, onToggle, canPick }) {
  const { t } = useLang()
  const k = useMedia('(max-width: 575.98px)') ? 1.8 : 1 // the map shrinks on a phone, its marks must not
  const colors = zoneColors(form.zones)
  const shown = choice.zones.filter((z) => Object.hasOwn(ZONE_POINTS, z.zone)).sort((a, b) => form.zones.includes(a.zone) - form.zones.includes(b.zone)) // the chosen ones on top
  const label = (z) => zoneName(t, z) + (mostSources(choice, z) > 1 && form.zones.includes(z) ? ` × ${sourcesIn(form, z)}` : '')
  return (
    <svg
      className="sqa-map sqa-zonemap mb-2"
      viewBox={MAP_VIEW.join(' ')}
      role="img"
      aria-label={t('trig.mapAlt', { zones: form.zones.map(label).join(', ') || '–' })}
    >
      <path className="sqa-map-land" d={LAND} />
      {shown.map(({ zone }) => {
        const [x, y] = ZONE_POINTS[zone].map((v, i) => v + (ASIDE[zone] || [0, 0])[i])
        const on = form.zones.includes(zone)
        const [labelX, labelY, anchor] = LABELS[zone] || BELOW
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
              <text x={labelX} y={labelY} textAnchor={anchor}>
                {label(zone)}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}
