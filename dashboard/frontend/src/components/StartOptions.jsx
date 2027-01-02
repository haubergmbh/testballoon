import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { registry } from '../plugins.js'
import { fitsSite, siteOf, testSite } from '../site.js'
import { PluginSlot } from './PluginView.jsx'

const WAIT_MS = 2000

// What a section can start by itself: { key, title, text }, plus what the start needs.
// pages: number of entered pages, specs: saved tests, null while loading.
// lists: the user may change the list of pages, so it is offered before it has any.
function ownOptions({ section, local, lists, pages, specs: all, site, spec, setSpec, t }) {
  const option = (key, more = {}) => ({ key, title: t('start.' + key), text: t(`start.${key}Text`), ...more })
  if (section === 'security') return [local ? option('basecheck') : option('check', { starts: ['gentle'] })]
  if (section !== 'smoke') return [option('check')]
  const specs = local ? all : all.filter((s) => fitsSite(s, site)) // the dialog of the own runner asks for the website itself
  const chosen = specs.find((s) => s.uuid === spec) || specs[0]
  if (local)
    return [
      pages > 0 && option('pages', { only: 'pages', starts: ['pages'] }),
      (specs.length > 0 || (lists && !pages)) && option('saved', { only: 'saved', starts: ['saved'], spec: specs.some((s) => s.uuid === spec) ? spec : '' }),
      lists && !pages && option('pages', { only: 'pages', starts: ['pages'] }),
    ].filter(Boolean)
  return [
    option('standard', { starts: ['standard'] }),
    chosen &&
      option('saved', {
        starts: ['saved'],
        label: chosen.name,
        domain: testSite(chosen),
        send: () => api.specRun(chosen.uuid),
        note: (chosen.default_identities || []).length > 0 && t('lib.runIds', { n: chosen.default_identities.length }),
        fields: (
          <select className="form-select form-select-sm mt-2" aria-label={t('start.which')} value={chosen.uuid} onChange={(e) => setSpec(e.target.value)}>
            {specs.map((s) => (
              <option key={s.uuid} value={s.uuid}>
                {s.name}
              </option>
            ))}
          </select>
        ),
      }),
  ].filter(Boolean)
}

// The options of a start dialog, core first, then those of the plugins (slot start-options). Every plugin calls
// onOptions(plugin name, [{ key, title, text, fields, note, label, domain, send, Form, blocked, starts }]) whenever its options change.
// children(option, chooser) draws the dialog; chooser is null with only one option.
// pick: what an earlier run was (again.js), chosen first: the option whose `starts` names it.
export default function StartOptions({ section, local, targetUuid, domain, view, pick = null, lists = false, children }) {
  const { t } = useLang()
  const wide = section === 'smoke'
  const [data, setData] = useState(wide ? null : { pages: 0, specs: [] })
  const [spec, setSpec] = useState(pick?.spec || '')
  const [chosen, setChosen] = useState('')
  const [extra, setExtra] = useState({})
  const onOptions = useCallback((plugin, list) => setExtra((old) => ({ ...old, [plugin]: list })), [])
  const picked = useRef(false) // another option may bring another dialog: the focus stays on the choice

  useEffect(() => {
    if (!wide) return undefined
    let alive = true
    Promise.all([
      api
        .specs()
        .then((r) => r.specs || [])
        .catch(() => []),
      local
        ? api
            .pages()
            .then((r) => (r.pages || []).length)
            .catch(() => 0)
        : 0,
    ]).then(([specs, pages]) => {
      if (alive) setData({ specs, pages })
    })
    return () => {
      alive = false
    }
  }, [wide, local])

  const options = useMemo(
    () =>
      data
        ? [
            ...ownOptions({ section, local, lists, ...data, site: view || siteOf(domain), spec, setSpec, t }),
            ...Object.entries(extra).flatMap(([plugin, list]) =>
              // a test of another website never starts from here
              list.filter((o) => !view || !o.domain || siteOf(o.domain) === view).map((o) => ({ ...o, key: `${plugin}-${o.key}` })),
            ),
          ]
        : [],
    [data, section, local, lists, domain, view, spec, extra, t],
  )
  const [late, setLate] = useState(false) // the options of the plugins come later; after a moment without the wanted one the dialog opens anyway
  const found = pick && !late ? options.find((o) => (o.starts || []).includes(pick.what)) : null
  const missing = useRef(true)
  missing.current = !found
  useEffect(() => {
    if (!pick) return undefined
    const timer = setTimeout(() => {
      if (missing.current) setLate(true)
    }, WAIT_MS)
    return () => clearTimeout(timer)
  }, [pick])
  const waits = Boolean(pick && pick.what && !found && !late)
  const unsure = pick && (!pick.sure || !found || (pick.spec && data && !data.specs.some((s) => s.uuid === pick.spec)))
  const option = options.find((o) => o.key === chosen) || found || options[0] || null
  const choice =
    options.length > 1 ? (
      <Choice
        options={options}
        value={option.key}
        focus={picked.current}
        onChange={(key) => {
          picked.current = true
          setChosen(key)
        }}
      />
    ) : null
  const chooser = unsure ? (
    <>
      <div className="alert alert-info py-2" role="status">
        {t('again.check')}
      </div>
      {choice}
    </>
  ) : (
    choice
  )
  return (
    <>
      {registry.slots['start-options'].length > 0 && (
        <PluginSlot name="start-options" section={section} targetUuid={targetUuid} domain={domain} view={view} onOptions={onOptions} />
      )}
      {data && !waits && children(option, chooser)}
    </>
  )
}

function Choice({ options, value, onChange, focus }) {
  const { t } = useLang()
  const box = useRef(null)
  useEffect(() => {
    if (focus) box.current.querySelector('input:checked')?.focus()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- once
  return (
    <fieldset ref={box} className="sqa-options mb-3">
      <legend className="fs-6 fw-semibold mb-2">{t('start.what')}</legend>
      {options.map((o) => (
        <div key={o.key} className={'sqa-option' + (o.key === value ? ' active' : '')}>
          <input
            id={'start-' + o.key}
            type="radio"
            name="start-option"
            className="form-check-input"
            checked={o.key === value}
            onChange={() => onChange(o.key)}
          />
          <div>
            <label htmlFor={'start-' + o.key}>
              <strong>{o.title}</strong>
              <small>{o.text}</small>
            </label>
            {o.key === value && o.fields}
            {o.key === value && o.note && <small>{o.note}</small>}
            {o.key === value && o.blocked && (
              <small className="text-danger" role="status">
                {o.blocked}
              </small>
            )}
          </div>
        </div>
      ))}
    </fieldset>
  )
}
