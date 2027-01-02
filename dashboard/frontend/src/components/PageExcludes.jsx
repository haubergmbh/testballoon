import { useEffect, useId, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { FieldLabel } from './Help.jsx'
import { SiteOption } from './Proof.jsx'

// Paths no run follows when it looks for pages, such as /old/*: one list per domain for all sections.
// domain: the one of this form, else the user chooses among several. onSaved: called with the stored list.
export default function PageExcludes({ domain = '', readOnly = false, onSaved = null }) {
  const { t } = useLang()
  const id = useId()
  const [lists, setLists] = useState(null) // {domain: [pattern]}
  const [site, setSite] = useState('')
  const [text, setText] = useState('')
  const [note, setNote] = useState(null) // { ok, refused }
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api
      .pages()
      .then((r) => setLists(r.finds ? r.exclude || {} : {}))
      .catch(() => setLists({}))
  }, [])
  const domains = Object.keys(lists || {})
  const at = domains.includes(domain) ? domain : domains.includes(site) ? site : domains[0] || ''
  const stored = ((lists || {})[at] || []).join('\n')
  useEffect(() => {
    setText(stored)
    setNote(null)
  }, [at]) // eslint-disable-line react-hooks/exhaustive-deps -- a saved list keeps what was refused in the field
  useEffect(() => {
    if (lists) setText(stored)
  }, [lists === null]) // eslint-disable-line react-hooks/exhaustive-deps -- only once loaded
  if (!at) return null

  const save = async () => {
    setBusy(true)
    try {
      const r = await api.pagesExclude(at, text)
      if (r.status !== 'ok') throw new Error('refused')
      setLists({ ...lists, [at]: r.exclude })
      if (onSaved) onSaved(r.exclude)
      setText([...r.exclude, ...r.refused].join('\n'))
      setNote({ ok: !r.refused.length, refused: r.refused })
    } catch {
      setNote({ ok: false, refused: [] })
    }
    setBusy(false)
  }
  return (
    <div className="mb-3">
      <FieldLabel htmlFor={id} help={t('help.pages.exclude', { domain: at })}>
        {t('pages.exclude')}
      </FieldLabel>
      {domains.length > 1 && !domains.includes(domain) && (
        <select className="form-select form-select-sm mb-1" aria-label={t('pages.excludeSite')} value={at} onChange={(e) => setSite(e.target.value)}>
          {domains.map((d) => (
            <SiteOption key={d} site={d} />
          ))}
        </select>
      )}
      <textarea
        id={id}
        className="form-control mb-1"
        rows={3}
        value={text}
        readOnly={readOnly}
        placeholder="/old/*"
        onChange={(e) => {
          setText(e.target.value)
          setNote(null)
        }}
      />
      {!readOnly && (
        <button type="button" className="btn btn-outline-secondary btn-sm" disabled={busy || text === stored} onClick={save}>
          {t('pages.excludeSave')}
        </button>
      )}
      {note && (
        <span className={'small ms-2 text-' + (note.ok ? 'success' : 'danger')} role="status">
          {note.ok ? t('rs.saved') + ' ✓' : note.refused.length ? t('pages.excludeRefused', { list: note.refused.join(', ') }) : t('pages.failed')}
        </span>
      )}
    </div>
  )
}
