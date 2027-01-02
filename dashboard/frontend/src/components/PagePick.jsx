import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { pathOf } from '../loadtest.js'
import { pickable } from '../pagecount.js'

// One page of the domain for a load test or a monitoring check: entered pages and pages that tests found. Nothing is
// taken over by itself, choosing one is the confirmation. Nothing while there are none.
export default function PagePick({ id, domain, path, onPick }) {
  const { t } = useLang()
  const [data, setData] = useState(null)
  const [first] = useState(path) // stays on offer after another choice
  useEffect(() => {
    let alive = true
    api
      .pages()
      .then((r) => {
        if (alive) setData(r)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  const entered = pickable(data?.pages, domain).map(pathOf)
  const found = pickable(
    (data?.found || []).filter((p) => !p.login),
    domain,
  ).map(pathOf)
  if (!entered.length && !found.length) return null
  const others = [...new Set([path, first, '/'])].filter((p) => p && !entered.includes(p) && !found.includes(p))
  const group = (label, paths) =>
    paths.length > 0 && (
      <optgroup label={t(label)}>
        {paths.map((p) => (
          <option key={p}>{p}</option>
        ))}
      </optgroup>
    )
  return (
    <>
      <label className="form-label small" htmlFor={id}>
        {t('pages.pick')}
      </label>
      <select id={id} className="form-select" value={path || '/'} onChange={(e) => onPick(e.target.value)}>
        {others.map((p) => (
          <option key={p}>{p}</option>
        ))}
        {group('pages.pickEntered', entered)}
        {group('pages.pickFound', found)}
      </select>
    </>
  )
}
