import { useCallback, useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { landingUrl } from '../links.js'
import CredentialSets from './CredentialSets.jsx'
import PageExcludes from './PageExcludes.jsx'
import { PluginSlot } from './PluginView.jsx'
import SettingsCard from './SettingsCard.jsx'
import { FieldLabel } from './Help.jsx'

const HIDDEN_KEY = 'sqa.pagesHint'
const hintHidden = () => {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1'
  } catch {
    return false
  }
}

// General settings, section "Pages for the tests": one list for all sections and the account that opens them.
// managed: the account is that of the browser test settings, intro: a control's own introduction. start: lets plugins start a test that finds pages (slot pages-bar). openSource: may show the note on Enterprise.
export default function Pages({
  open = false,
  readOnly = false,
  managed = false,
  intro = '',
  start = null,
  canStart = false,
  targetUuid = '',
  openSource = false,
}) {
  const { t, lang } = useLang()
  const [data, setData] = useState(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null) // { added, refused } of the last save
  const [failed, setFailed] = useState(false)
  const [chosen, setChosen] = useState([]) // found pages to add
  const [noHint, setNoHint] = useState(hintHidden)
  const load = useCallback(
    () =>
      api
        .pages()
        .then(setData)
        .catch(() => setFailed(true)),
    [],
  )
  useEffect(() => {
    load()
  }, [load])

  const act = async (work) => {
    setBusy(true)
    setFailed(false)
    try {
      await work()
    } catch {
      setFailed(true)
    }
    await load()
    setBusy(false)
  }
  const add = (e) => {
    e.preventDefault()
    act(async () => {
      const r = await api.pagesAdd(text)
      setDone(r)
      setText((r.refused || []).join('\n'))
    })
  }
  const remove = (url) =>
    act(async () => {
      setDone(null)
      await api.pagesRemove([url])
    })
  const toggle = (url) => setChosen((c) => (c.includes(url) ? c.filter((u) => u !== url) : [...c, url]))
  const addFound = () =>
    act(async () => {
      setDone(await api.pagesAdd(chosen.join('\n')))
      setChosen([])
    })
  const hide = () => {
    setNoHint(true)
    try {
      localStorage.setItem(HIDDEN_KEY, '1')
    } catch {
      /* private mode */
    }
  }
  const pages = data ? data.pages : []
  const found = (!readOnly && data?.found) || []

  return (
    <SettingsCard id="pages" title={t('pages.title')} words="pages" defaultOpen={open}>
      <p className="sqa-muted">{intro || t('pages.intro')}</p>
      {failed && (
        <div className="alert alert-danger py-2" role="alert">
          {t('pages.failed')}
        </div>
      )}
      {done && (
        <div className={'alert py-2 alert-' + (done.refused?.length ? 'warning' : 'success')} role="status">
          {t('pages.added', { n: done.added })}
          {done.refused?.length > 0 && (
            <>
              {' '}
              {t('pages.refused')}
              {done.refused.map((r) => (
                <code key={r} className="d-block text-break">
                  {r}
                </code>
              ))}
            </>
          )}
        </div>
      )}
      {!readOnly && start && <PluginSlot name="pages-bar" start={start} canStart={canStart} targetUuid={targetUuid} />}
      {data && !pages.length && <p className="sqa-muted">{t(data.domains.length ? 'pages.none' : 'pages.noDomain')}</p>}
      {pages.length > 0 && (
        <>
          <p className="fw-semibold mb-1">{t('pages.count', { n: pages.length })}</p>
          <ul className="list-group mb-3 overflow-auto" style={{ maxHeight: 320 }}>
            {pages.map((p) => (
              <li key={p.url} className="list-group-item d-flex gap-2 justify-content-between align-items-center py-1">
                <span className="text-break small">{p.url}</span>
                {!readOnly && (
                  <button
                    type="button"
                    className="btn btn-sm btn-link text-danger"
                    disabled={busy}
                    onClick={() => remove(p.url)}
                    aria-label={`${t('pages.remove')}: ${p.url}`}
                    title={t('pages.remove')}
                  >
                    <i className="bi bi-trash" aria-hidden="true"></i>
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {found.length > 0 && (
        <fieldset className="mb-3">
          <legend className="fs-6 fw-semibold mb-1">{t('pages.found', { n: found.length })}</legend>
          <p className="small sqa-muted mb-2">{t('pages.foundHint')}</p>
          <div className="overflow-auto mb-2" style={{ maxHeight: 240 }}>
            {found.map((p, i) => (
              <div className="form-check" key={p.url}>
                <input id={'pages-found-' + i} type="checkbox" className="form-check-input" checked={chosen.includes(p.url)} onChange={() => toggle(p.url)} />
                <label className="form-check-label small text-break" htmlFor={'pages-found-' + i}>
                  {p.url}
                </label>
              </div>
            ))}
          </div>
          <button type="button" className="btn btn-outline-primary btn-sm" disabled={busy || !chosen.length} onClick={addFound}>
            {t('pages.foundAdd', { n: chosen.length })}
          </button>
        </fieldset>
      )}
      {!readOnly && data && data.domains.length > 0 && (
        <form onSubmit={add} className="mb-3">
          <FieldLabel htmlFor="pages-new" help={t('help.pages.add')}>
            {t('pages.add')}
          </FieldLabel>
          <textarea
            id="pages-new"
            className="form-control mb-2"
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`https://${data.domains[0]}/course/view.php?id=2`}
          />
          <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>
            {t('pages.save')}
          </button>
        </form>
      )}
      {data?.finds && <PageExcludes readOnly={readOnly} />}
      {!readOnly && !managed && (
        <>
          <h3 className="h6">{t('pages.login')}</h3>
          <details className="mb-3">
            <summary>{t('pages.howto')}</summary>
            <ol className="mt-2 mb-2">
              {[1, 2, 3, 4].map((n) => (
                <li key={n}>{t('pages.step' + n)}</li>
              ))}
            </ol>
            <p className="small sqa-muted mb-0">{t('pages.loginWhere')}</p>
          </details>
          <CredentialSets />
        </>
      )}
      {openSource && !noHint && pages.length > 0 && (
        <div className="alert alert-info d-flex flex-wrap gap-2 justify-content-between align-items-center py-2 mt-3 mb-0">
          <span>
            {t('pages.upgrade', { n: pages.length })}{' '}
            <a href={landingUrl(lang)} target="_blank" rel="noopener noreferrer">
              {t('pages.more')}
            </a>
          </span>
          <button type="button" className="btn btn-sm btn-link p-0" onClick={hide}>
            {t('pages.hide')}
          </button>
        </div>
      )}
    </SettingsCard>
  )
}
