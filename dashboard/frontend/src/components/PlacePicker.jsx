import { useEffect, useState } from 'react'
import { findCities, nearestCity, parseCities } from '../citysearch.js'
import { useLang } from '../i18n.js'

let cities = null
export function useCities(wanted) {
  const [list, setList] = useState(cities)
  useEffect(() => {
    if (!wanted || list) return undefined
    let alive = true
    import('../cities.js')
      .then((m) => {
        cities = cities || parseCities(m.CITIES)
        if (alive) setList(cities)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [wanted, list])
  return list
}

export function placeName(list, place, lang) {
  const city = list && nearestCity(list, place)
  return city ? city[lang] || city.en : `${place.lat}, ${place.lon}`
}

// Where the tested site is: search a city or click the map (LoadMap onPick). isSet: the user chose a place
// before. label, clear: other words than for a site whose place is estimated otherwise.
export default function PlacePicker({ isSet, busy, label, clear, onPick, onClose }) {
  const { t, lang } = useLang()
  const list = useCities(true)
  const [text, setText] = useState('')
  const hits = list ? findCities(list, text) : []
  return (
    <div className="sqa-place">
      <label className="form-label small mb-1" htmlFor="load-place">
        {label || t('place.search')}
      </label>
      <input id="load-place" type="search" className="form-control" autoComplete="off" autoFocus value={text} onChange={(e) => setText(e.target.value)} />
      {hits.length > 0 && (
        <div className="list-group mt-1">
          {hits.map((c) => (
            <button
              key={c.lat + ',' + c.lon}
              type="button"
              disabled={busy}
              className="list-group-item list-group-item-action py-2"
              onClick={() => onPick({ lat: c.lat, lon: c.lon })}
            >
              {c[lang] || c.en}
              {c.country && <span className="sqa-muted"> ({c.country})</span>}
            </button>
          ))}
        </div>
      )}
      {list && text.trim().length > 1 && !hits.length && <p className="small mb-0 mt-1">{t('place.none')}</p>}
      <div className="d-flex flex-wrap gap-2 mt-2">
        {isSet && (
          <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy} onClick={() => onPick(null)}>
            {clear || t('place.auto')}
          </button>
        )}
        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={onClose}>
          {t('trig.cancel')}
        </button>
      </div>
    </div>
  )
}
