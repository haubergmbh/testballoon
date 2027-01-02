import { WORLD } from './worldmap.js'

// The dashboard's own runner: always alone, on the map only where the user put it.
export const LOCAL_ZONE = 'local'
// The engine says which zones there are and how they are called (learnZones), so a new one needs no new version. These are only
// for an older engine and for earlier runs. In their fixed order, same as ZONES in db/loadlib.py.
const OWN = {
  nbg1: ['hetzner', 'de', 49.45, 11.08, 'DE'],
  fsn1: ['hetzner', 'de', 50.48, 12.37, 'DE'],
  hel1: ['hetzner', 'eu', 60.17, 24.94, 'FI'],
  ash: ['hetzner', 'world', 39.04, -77.49, 'US'], // ash and sin only in earlier runs
  sin: ['hetzner', 'world', 1.29, 103.85, 'SG'],
  spar: ['scaleway', 'eu', 48.86, 2.35, 'FR'],
  sams: ['scaleway', 'eu', 52.37, 4.9, 'NL'],
  swaw: ['scaleway', 'eu', 52.23, 21.01, 'PL'],
  bfra: ['bunny', 'de', 50.11, 8.68, 'DE'],
  bmad: ['bunny', 'eu', 40.42, -3.7, 'ES'],
  bsto: ['bunny', 'eu', 59.33, 18.07, 'SE'],
  blax: ['bunny', 'world', 34.05, -118.24, 'US'],
  bsao: ['bunny', 'world', -23.55, -46.63, 'BR'],
  bjnb: ['bunny', 'world', -26.2, 28.05, 'ZA'],
  btyo: ['bunny', 'world', 35.69, 139.69, 'JP'],
  bsyd: ['bunny', 'world', -33.87, 151.21, 'AU'],
  afra: ['aws', 'de', 50.11, 8.68, 'DE'],
  apar: ['aws', 'eu', 48.86, 2.35, 'FR'],
  amil: ['aws', 'eu', 45.46, 9.19, 'IT'],
  aspa: ['aws', 'eu', 41.65, -0.89, 'ES'],
  asto: ['aws', 'eu', 59.33, 18.07, 'SE'],
  alon: ['aws', 'world', 51.5, -0.12, 'GB'],
  azrh: ['aws', 'world', 47.38, 8.54, 'CH'],
  aiad: ['aws', 'world', 39.04, -77.49, 'US'],
  aqro: ['aws', 'world', 20.59, -100.39, 'MX'],
  asin: ['aws', 'world', 1.29, 103.85, 'SG'],
  ahkg: ['aws', 'world', 22.32, 114.17, 'HK'],
  asao: ['aws', 'world', -23.55, -46.63, 'BR'],
  acpt: ['aws', 'world', -33.92, 18.42, 'ZA'],
  abom: ['aws', 'world', 19.08, 72.88, 'IN'],
  atyo: ['aws', 'world', 35.69, 139.69, 'JP'],
  asyd: ['aws', 'world', -33.87, 151.21, 'AU'],
}
export const ZONES = Object.keys(OWN)
const PLACES = new Map(ZONES.map((z) => [z, { provider: OWN[z][0], level: OWN[z][1], lat: OWN[z][2], lon: OWN[z][3], country: OWN[z][4] }]))
// What a customer chooses by: Germany, the EU outside Germany, everywhere else.
export const LEVELS = ['de', 'eu', 'world']

// What the engine says about zones; it goes before what this version knows. rows: [{ zone, provider, level, lat, lon, country, names }].
// missing: only zones without a name so far, for what an earlier run kept (params.places).
export function learnZones(rows, missing = false) {
  for (const { zone, provider, level, lat, lon, country, names } of rows || []) {
    if (missing && PLACES.has(zone)) continue
    const said = Object.entries({ provider, level, country, names, ...(lat == null || lon == null ? {} : { lat, lon }) }).filter(([, v]) => v != null)
    if (said.length) PLACES.set(zone, { ...PLACES.get(zone), ...Object.fromEntries(said) })
  }
}
// { zone: place } as rows for learnZones().
export const placeRows = (places) => Object.entries(places || {}).map(([zone, place]) => ({ zone, ...place }))
const placeOf = (zone) => PLACES.get(zone) || {}
export const cloudOf = (zone) => placeOf(zone).provider || 'hetzner'
export const levelOf = (zone) => placeOf(zone).level || 'world'
// { lat, lon } of a zone, null when nobody says where it is.
export const whereIs = (zone) => (placeOf(zone).lat == null ? null : { lat: placeOf(zone).lat, lon: placeOf(zone).lon })
// The same on a map.
export const pointOf = (zone, map = WORLD) => (whereIs(zone) ? map.project(placeOf(zone).lon, placeOf(zone).lat) : null)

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

// With its provider: "Nuremberg (Hetzner)". Without only where the provider stands next to it.
export function zoneName(t, zone, withCloud = true) {
  if (zone === LOCAL_ZONE) return t('zone.' + zone)
  const { names = {}, provider } = placeOf(zone)
  const name = names[globalThis.document?.documentElement.lang] || names.en || (ZONES.includes(zone) ? t('zone.' + zone) : zone)
  return provider && withCloud ? `${name} (${cloudName(t, provider)})` : name
}

// Country of a zone in the language of the page, '' when nobody says it.
export function countryName(zone) {
  const { country } = placeOf(zone)
  if (!/^[A-Z]{2}$/.test(country || '')) return ''
  return new Intl.DisplayNames([globalThis.document?.documentElement.lang || 'en'], { type: 'region' }).of(country)
}

// Countries people also call something else, as zone.also.<country> in the language files. Only the search uses them.
const ALSO = ['GB', 'US']

// Does a zone fit what someone looks for: part of its place, country or provider, each word somewhere?
export function zoneFits(t, zone, query) {
  const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const { country } = placeOf(zone)
  const also = ALSO.includes(country) ? t('zone.also.' + country) : ''
  const text = plain([zoneName(t, zone), countryName(zone), also].join(' '))
  return plain(query)
    .split(/\s+/)
    .every((word) => text.includes(word))
}

// Name of a cloud; a new one under its own name.
export const CLOUDS = ['hetzner', 'scaleway', 'bunny', 'aws', 'ionos', 'upcloud']
export const cloudName = (t, cloud) => (CLOUDS.includes(cloud) ? t('trig.cloud.' + cloud) : cloud)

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
