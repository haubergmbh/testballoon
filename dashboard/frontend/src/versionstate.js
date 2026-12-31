// How the Moodle tab reads GET /api/versions. The server rates every version; this picks what to say.
const ORDER = ['down', 'warn', 'unknown', 'ok']

// Names of the systems for the texts ({app}, {shop}, {service}); shop is the text ver.shop.<system>.
const SYSTEMS = {
  moodle: { app: 'Moodle', shop: 'ver.shop.moodle', service: 'moodle.org' },
  wordpress: { app: 'WordPress', shop: 'ver.shop.wordpress', service: 'WordPress.org' },
}
export function namesOf(app, t) {
  const system = SYSTEMS[app] || SYSTEMS.moodle
  return { ...system, shop: t(system.shop) }
}

const SILENT_S = 2 * 86400 // the plugin asks every 15 minutes, on a quiet WordPress only with the next visit

// ok = paired, down = the website stopped asking, unknown = not confirmed yet. Old plugins never ask (synced is null).
export function pairingState(pairing, now = Date.now() / 1000) {
  if (!pairing.since) return 'unknown'
  return pairing.synced && now - pairing.synced > SILENT_S ? 'down' : 'ok'
}

// { state, key, n }: key names the texts ver.v.* and ver.t.*, n = how many of Moodle and its plugins have a newer version.
export function verdictOf(site) {
  const n = [site.core, ...site.plugins].filter((p) => p && p.updates.length).length
  const key = ['off', 'stale'].includes(site.problem) || !site.checked_at ? site.problem : site.state
  return { state: site.state, key, n }
}

// The explanation below the verdict; one case reads differently for WordPress.
export function verdictText(site, key) {
  if (key === 'down' && !site.core.updates.some((u) => u.kind === 'fix')) return 'ver.t.insecure'
  return 'ver.t.' + key
}

// What needs a look comes first.
export function byUrgency(plugins) {
  return [...plugins].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.name.localeCompare(b.name))
}

export function versionText({ release, version }) {
  return release && release !== version ? `${release} (${version})` : version
}
