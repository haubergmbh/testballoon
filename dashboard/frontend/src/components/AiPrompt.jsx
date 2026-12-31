import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { aiErrText } from '../runerror.js'
import SettingsCard from './SettingsCard.jsx'
import { FieldLabel } from './Help.jsx'

const MAX_LENGTH = 4000 // db/aiprompts.py

// Own instructions for the AI in one section. Open source starts empty, Enterprise with a template.
export default function AiPrompt({ area, readOnly = false }) {
  const { t } = useLang()
  return (
    <SettingsCard title={t('prompt.title')} defaultOpen>
      <AiPromptForm area={area} readOnly={readOnly} />
    </SettingsCard>
  )
}

// The field itself. Area 'site' = about the website, goes along in every section and has no template.
export function AiPromptForm({ area, readOnly = false }) {
  const { t, lang } = useLang()
  const [stored, setStored] = useState(null) // { text, default, custom }
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState(null) // { ok, text }

  const id = 'ai-prompt-' + area
  const words = area === 'site' ? 'prompt.site.' : 'prompt.'

  const load = () =>
    api.aiPrompts(lang).then((r) => {
      setStored(r.prompts[area])
      setText(r.prompts[area].text)
    })
  useEffect(() => {
    setStored(null)
    setNote(null)
    load().catch(() => setNote({ ok: false, text: t('ai.loadFailed') }))
  }, [area, lang]) // eslint-disable-line react-hooks/exhaustive-deps -- texts do not reload the field

  // Saving the untouched template keeps it a template, so later versions of it arrive.
  const save = () => {
    setBusy(true)
    setNote(null)
    api
      .aiPromptSave(area, text.trim() === stored.default ? null : text)
      .then((r) => {
        if (r.status !== 'ok') throw new Error(r.reason)
      })
      .then(load)
      .then(() => setNote({ ok: true, text: t('rs.saved') }))
      .catch((e) => setNote({ ok: false, text: aiErrText(t, e && e.message) }))
      .finally(() => setBusy(false))
  }

  return (
    <>
      <p className="sqa-muted small">{t(words + 'intro')}</p>
      {stored && (
        <>
          <FieldLabel htmlFor={id} help={t(words === 'prompt.site.' ? 'help.ai.site' : 'help.ai.prompt')}>
            {t(words + 'label')}
          </FieldLabel>
          <textarea
            id={id}
            className="form-control"
            rows={8}
            maxLength={MAX_LENGTH}
            value={text}
            disabled={readOnly || busy}
            placeholder={t(words + 'example')}
            onChange={(e) => {
              setText(e.target.value)
              setNote(null)
            }}
          />
          {!readOnly && (
            <div className="d-flex flex-wrap align-items-center gap-2 mt-3">
              <button type="button" className="btn btn-primary btn-sm" disabled={busy || text === stored.text} onClick={save}>
                {t(words + 'save')}
              </button>
              {stored.default && text !== stored.default && (
                <button
                  type="button"
                  className="btn btn-outline-secondary btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setText(stored.default)
                    setNote(null)
                  }}
                >
                  {t('prompt.reset')}
                </button>
              )}
            </div>
          )}
        </>
      )}
      {note && (
        <div className={'small mt-2 ' + (note.ok ? 'text-success' : 'text-danger')} role={note.ok ? 'status' : 'alert'}>
          {note.text}
        </div>
      )}
    </>
  )
}
