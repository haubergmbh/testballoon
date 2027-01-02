import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { localeFor } from '../time.js'
import { RESULT_SECTIONS } from '../resultsections.js'
import { SECTION_KEYS } from '../sectionlights.js'
import { sectionOf } from '../routes.js'
import { Light } from './ResultBlocks.jsx'

// What the result page of its section says about a run with these findings (resultsections.js).
export function runView(run, findings, { t, lang }) {
  const spec = RESULT_SECTIONS[SECTION_KEYS[sectionOf(run.suite)]]
  if (!spec) return { state: 'unknown', headline: '', parts: [] }
  const number = (v, digits = 0) => Number(v).toLocaleString(localeFor(lang), { minimumFractionDigits: digits, maximumFractionDigits: digits })
  return spec.view(run, findings, { t, lang, number })
}

// The same with the findings loaded here; null while they load.
// run: null gives null. rev changes when findings were hidden or shown again.
export function useRunView(run, rev) {
  const { t, lang } = useLang()
  const [loaded, setLoaded] = useState(null) // {id, findings}
  const id = run ? run.run_uuid : ''
  useEffect(() => {
    if (!id) return undefined
    let alive = true
    api
      .findings(id)
      .then((f) => (Array.isArray(f) ? f : null))
      .catch(() => null)
      .then((findings) => {
        if (alive) setLoaded({ id, findings })
      })
    return () => {
      alive = false
    }
  }, [id, rev])

  if (!run) return null
  const ready = loaded && loaded.id === id
  if (!ready && SECTION_KEYS[sectionOf(run.suite)]) return null
  return runView(run, ready ? loaded.findings : null, { t, lang })
}

// Traffic light of one run, by the same rules as the result page of its section. headline: with the
// verdict sentence instead of the bare icon. Also offered to plugins.
export default function RunLight({ run, headline = false }) {
  const view = useRunView(run)
  if (!view)
    return (
      <span className="sqa-muted" aria-busy="true">
        …
      </span>
    )
  return headline ? (
    <>
      <Light state={view.state} /> <span>{view.headline}</span>
    </>
  ) : (
    <Light state={view.state} compact />
  )
}
