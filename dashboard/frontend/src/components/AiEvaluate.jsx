import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { aiErrText } from '../runerror.js'
import AiEval from './AiEval.jsx'
import AiProgress, { aiRunning } from './AiProgress.jsx'
import { AiSetup } from './AiText.jsx'
import { PluginSlot } from './PluginView.jsx'
import { ActionMenu } from './tablekit.jsx'

// Evaluate one run with the user's AI provider and show the stored answers as text. Mount it with the run
// as key. The menu "AI tools" is drawn into menuNode, among the buttons of the run. children(state) draws the parts with the
// progress or an error; the answers follow below. Enterprise adds entries to the menu (slot ai-result) and the chat below an answer (slot ai-answer).
export default function AiEvaluate({ run, ready, readOnly, includeHidden, onSetup, menuNode, children }) {
  const { t, lang } = useLang()
  const [evals, setEvals] = useState([])
  const [busy, setBusy] = useState('') // '' | asked | resumed = asked before this view opened
  const [setup, setSetup] = useState(false)
  const [error, setError] = useState('')
  const alive = useRef(true)
  const job = 'run:' + run.run_uuid

  const load = useCallback(
    () =>
      api.aiEval(run.run_uuid, includeHidden).then((rows) => {
        if (alive.current) setEvals(Array.isArray(rows) ? rows : [])
      }),
    [run.run_uuid, includeHidden],
  )
  useEffect(() => {
    alive.current = true
    load().catch(() => {})
    return () => {
      alive.current = false
    }
  }, [load])
  useEffect(() => {
    let live = true
    if (!readOnly)
      aiRunning(job).then((yes) => {
        if (live && yes) setBusy((b) => b || 'resumed')
      })
    return () => {
      live = false
    }
  }, [job, readOnly])
  const ended = async (reason) => {
    await load().catch(() => {})
    if (!alive.current) return
    if (reason) setError(aiErrText(t, reason))
    setBusy('')
  }

  const evaluate = async () => {
    if (!ready) {
      setSetup(true)
      return
    }
    setBusy('asked')
    setError('')
    try {
      const r = await api.aiEvaluate(run.run_uuid, lang)
      if (r.status !== 'ok') throw new Error(r.reason)
      await load()
    } catch (e) {
      if (alive.current) setError(aiErrText(t, e && e.message))
    }
    if (alive.current) setBusy('')
  }

  return (
    <>
      {!readOnly &&
        menuNode &&
        createPortal(
          <ActionMenu
            text={t('ai.tools')}
            icon="bi-stars"
            className="btn btn-outline-secondary"
            items={[{ icon: 'bi-stars', label: t(evals.length ? 'cmp.aiAgain' : 'ai.evaluate'), disabled: Boolean(busy), onClick: evaluate }]}
          >
            <PluginSlot name="ai-result" run={run} />
            {ready && <p className="sqa-menu-note">{t('cmp.aiPrivacy')}</p>}
          </ActionMenu>,
          menuNode,
        )}
      {children(
        !readOnly && (busy || error || (setup && !ready)) && (
          <div className="d-print-none">
            {busy && <AiProgress job={job} onEnd={busy === 'resumed' ? ended : undefined} />}
            {error && (
              <div className="alert alert-warning mb-0" role="alert">
                {error}
              </div>
            )}
            {setup && !ready && <AiSetup onSetup={onSetup} />}
          </div>
        ),
      )}
      <AiEval evals={evals} suite={run.suite} readOnly={readOnly} />
    </>
  )
}
