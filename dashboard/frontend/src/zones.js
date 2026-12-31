// The dashboard's own runner: always alone, on the map only where the user put it.
export const LOCAL_ZONE = 'local'
// Runner zones of a load test in their fixed order, same as ZONES in db/loadlib.py. The clouds have limits of their own.
export const CLOUDS = { hetzner: ['nbg1', 'ash', 'sin'], bunny: ['bfra', 'bmad', 'bsto', 'blax', 'bsao', 'bjnb', 'btyo', 'bsyd'] }
export const ZONES = Object.values(CLOUDS).flat()
export const cloudOf = (zone) => Object.keys(CLOUDS).find((c) => CLOUDS[c].includes(zone)) || 'hetzner'

// A load test has at most three zones, so three colours are enough. They are checked for colour vision deficiency against the
// card background. The first zones have a fixed colour, the others take a free one.
const PALETTE = ['var(--tb-zone-1)', 'var(--tb-zone-2)', 'var(--tb-zone-3)']
const FIXED = { nbg1: PALETTE[0], ash: PALETTE[1], sin: PALETTE[2], [LOCAL_ZONE]: PALETTE[0] }

// Colour of each zone of one load test, the same in every chart and on the map. The order of zones does not matter.
export function zoneColors(zones) {
  const out = Object.fromEntries(zones.filter((z) => FIXED[z]).map((z) => [z, FIXED[z]]))
  const free = PALETTE.filter((c) => !Object.values(out).includes(c))
  ZONES.filter((z) => zones.includes(z) && !out[z]).forEach((z, i) => {
    out[z] = free[i % free.length] || PALETTE[i % 3]
  })
  return out
}

export function zoneName(t, zone) {
  return zone === LOCAL_ZONE || ZONES.includes(zone) ? t('zone.' + zone) : zone
}

// "nbg1, ash" of a stored run; anything else already is a name.
// "nbg1 (2)" are two sources in that zone.
export function zoneNames(t, text) {
  return String(text || '')
    .split(', ')
    .map((z) => {
      const [, zone, count = ''] = /^(\S+)( \(\d+\))$/.exec(z) || ['', z]
      return zoneName(t, zone) + count
    })
    .join(', ')
}

// "nbg1-2" is the second source of nbg1 (sources() in db/loadlib.py).
export const zoneOf = (source) => source.split('-')[0]

export function sourcesOf(params) {
  return params.zones.flatMap((z) => Array.from({ length: (params.sources || {})[z] || 1 }, (_, i) => (i ? `${z}-${i + 1}` : z)))
}
