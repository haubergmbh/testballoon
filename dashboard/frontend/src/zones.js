import { project } from './worldmap.js'

// The dashboard's own runner: always alone, on the map only where the user put it.
export const LOCAL_ZONE = 'local'
// Runner zones of a load test that have a name of our own, in their fixed order, same as ZONES in db/loadlib.py.
const OWN = {
  nbg1: ['hetzner', 'de', 49.45, 11.08],
  fsn1: ['hetzner', 'de', 50.48, 12.37],
  ash: ['hetzner', 'world', 39.04, -77.49], // ash and sin only in earlier runs
  sin: ['hetzner', 'world', 1.29, 103.85],
  spar: ['scaleway', 'eu', 48.86, 2.35],
  sams: ['scaleway', 'eu', 52.37, 4.9],
  swaw: ['scaleway', 'eu', 52.23, 21.01],
  bfra: ['bunny', 'de', 50.11, 8.68],
  bmad: ['bunny', 'eu', 40.42, -3.7],
  bsto: ['bunny', 'eu', 59.33, 18.07],
  blax: ['bunny', 'world', 34.05, -118.24],
  bsao: ['bunny', 'world', -23.55, -46.63],
  bjnb: ['bunny', 'world', -26.2, 28.05],
  btyo: ['bunny', 'world', 35.69, 139.69],
  bsyd: ['bunny', 'world', -33.87, 151.21],
  aiad: ['aws', 'world', 39.04, -77.49],
  asin: ['aws', 'world', 1.29, 103.85],
  asao: ['aws', 'world', -23.55, -46.63],
  acpt: ['aws', 'world', -33.92, 18.42],
  abom: ['aws', 'world', 19.08, 72.88],
  atyo: ['aws', 'world', 35.69, 139.69],
  asyd: ['aws', 'world', -33.87, 151.21],
}
export const ZONES = Object.keys(OWN)
const PLACES = new Map(ZONES.map((z) => [z, { provider: OWN[z][0], level: OWN[z][1], lat: OWN[z][2], lon: OWN[z][3] }]))
// What a customer chooses by: Germany, the EU outside Germany, everywhere else.
export const LEVELS = ['de', 'eu', 'world']

// Zones this version does not know yet: the engine says cloud, level, place and names, a run keeps them (params.places).
// rows: [{ zone, provider, level, lat, lon, names }].
export function learnZones(rows) {
  for (const { zone, provider, level, lat, lon, names } of rows || []) if (!Object.hasOwn(OWN, zone)) PLACES.set(zone, { provider, level, lat, lon, names })
}
const placeOf = (zone) => PLACES.get(zone) || {}
export const cloudOf = (zone) => placeOf(zone).provider || 'hetzner'
export const levelOf = (zone) => placeOf(zone).level || 'world'
// { lat, lon } of a zone, null when nobody says where it is.
export const whereIs = (zone) => (placeOf(zone).lat == null ? null : { lat: placeOf(zone).lat, lon: placeOf(zone).lon })
// The same on the map.
export const pointOf = (zone) => (whereIs(zone) ? project(placeOf(zone).lon, placeOf(zone).lat) : null)

// A load test has at most three zones, so three colours are enough. They are checked for colour vision deficiency against the
// card background. The first zones have a fixed colour, the others take a free one.
const PALETTE = ['var(--tb-zone-1)', 'var(--tb-zone-2)', 'var(--tb-zone-3)']
const FIXED = { nbg1: PALETTE[0], ash: PALETTE[1], sin: PALETTE[2], [LOCAL_ZONE]: PALETTE[0] }

const order = (zone) => (ZONES.includes(zone) ? ZONES.indexOf(zone) : ZONES.length)

// Colour of each zone of one load test, the same in every chart and on the map. The order of zones does not matter.
export function zoneColors(zones) {
  const out = Object.fromEntries(zones.filter((z) => FIXED[z]).map((z) => [z, FIXED[z]]))
  const free = PALETTE.filter((c) => !Object.values(out).includes(c))
  const rest = zones.filter((z) => !out[z]).sort((a, b) => order(a) - order(b) || (a < b ? -1 : 1))
  rest.forEach((z, i) => {
    out[z] = free[i % free.length] || PALETTE[i % 3]
  })
  return out
}

export function zoneName(t, zone) {
  if (zone === LOCAL_ZONE || ZONES.includes(zone)) return t('zone.' + zone)
  const names = placeOf(zone).names || {}
  return names[globalThis.document?.documentElement.lang] || names.en || zone
}

// With country and provider, for the list of the chosen zones.
export const zonePlace = (t, zone) => (ZONES.includes(zone) ? t('zone.place.' + zone) : zoneName(t, zone))
// Name of a cloud; a new one under its own name.
export const cloudName = (t, cloud) => (['hetzner', 'scaleway', 'bunny', 'aws'].includes(cloud) ? t('trig.cloud.' + cloud) : cloud)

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
