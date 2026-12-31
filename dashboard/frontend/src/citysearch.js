// Search in cities.js (loaded on demand) and the name for a point on the map. No React, unit-tested in test/loadlive.test.mjs.
const plain = (s) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')

export function parseCities(text) {
  return text.split('\n').map((line) => {
    const [de, en, country, lat, lon] = line.split('|')
    return { de, en: en || de, country, lat: Number(lat), lon: Number(lon) }
  })
}

// Largest first (the order of the file); names that start with the text come before the others.
export function findCities(cities, text, max = 6) {
  const q = plain(text.trim())
  if (q.length < 2) return []
  const starts = []
  const contains = []
  for (const c of cities) {
    const names = [plain(c.de), plain(c.en)]
    if (names.some((n) => n.startsWith(q))) starts.push(c)
    else if (names.some((n) => n.includes(q))) contains.push(c)
  }
  return [...starts, ...contains].slice(0, max)
}

// The closest city within 300 km, else null.
export function nearestCity(cities, { lat, lon }) {
  let best = null
  let min = 300
  for (const c of cities) {
    const dLon = Math.abs(((c.lon - lon + 540) % 360) - 180) * Math.cos((lat * Math.PI) / 180)
    const km = Math.hypot(c.lat - lat, dLon) * 111
    if (km < min) {
      min = km
      best = c
    }
  }
  return best
}
