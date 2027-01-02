import { useState, useRef, useCallback, useEffect } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { requestErrText, runCodeText, runErrText, startErrText } from '../runerror.js'
import { targetHost } from '../errors.js'
import { siteOf } from '../site.js'
import { fmtDateTime } from '../time.js'
import LocalRunModal from './LocalRunModal.jsx'
import { againTarget } from '../again.js'
import { usedText } from '../loadtest.js'
import LoadRunModal from './LoadRunModal.jsx'
import { StopRun } from './RunsTable.jsx'
import PagesNote from './PagesNote.jsx'
import StartOptions from './StartOptions.jsx'
import TargetField from './TargetField.jsx'

// Starts tests: asks for confirmation, shows "queued" at once, asks the server until the test has ended and
// then links to the result.
//
// useRunTrigger returns { startRun, showHint, ui }: call startRun(kind, { run?, target? }) from a button, render {ui}
// once at the app root. Errors are the safe messages of the server, never raw ones.
// A plugin starts its own test with startRun('plugin', { label, ask, send }): send() posts to its route and answers like
// /api/run/start; domain is the tested site; label names the test, ask is the question of the modal. With Form the plugin brings its own dialog
// ({ pending with targets and targetUuid, onConfirm(values), onCancel }) and send gets the values.
// local: the modal asks for the address (and the saved test); kind 'suite' = every check.
// section: the dialog also asks what to test, when the section offers more than one thing (StartOptions.jsx).
// onViewResult(run_uuid, kind) opens the result of an ended run.
// view: host of the site the page shows, offered when the start names no address.
// onStarted(site, kind): a run of this site was queued, so the page can show it.
// onEnded(run_uuid, kind): a run started with follow has ended; true = the page opened its result.
// targets: the domains a control plugin sets; the dialogs offer them and the run goes to the chosen one.

const POLL_MS = 4000
const KIND_KEYS = {
  performance: 'trig.kindLoad',
  security: 'sec.security',
  accessibility: 'sec.accessibility',
  lighthouse: 'sec.lighthouse',
}
const MAX_POLLS = 450 // ~30 min ceiling, a run over many pages takes a while; the reconcile/hardtimeout settles anything longer server-side.

// Map a machine reject reason (from run_start) to a translated message; prefer a server-supplied safe detail.
function rejectMessage(res, t) {
  if (res && res.safe_error) return String(res.safe_error)
  if (res && res.reason === 'free_used' && res.next_free) return t('run.err.free_used_until', { at: fmtDateTime(res.next_free) })
  return startErrText(t, res && res.reason)
}

export function useRunTrigger({
  onViewResult,
  targetUuid,
  local = false,
  credit,
  onNeedProof,
  onOpenView,
  onAddTest = null,
  onAddPages = null,
  onStarted,
  onEnded,
  view = '',
  targets = [],
}) {
  const { t } = useLang()
  const [pending, setPending] = useState(null) // { kind, run, target } → the confirm modal is open
  const [toast, setToast] = useState(null) // { phase, kind, run, taskUuid, msg }
  const timer = useRef(null)
  const polls = useRef(0)
  const follow = useRef('') // the run whose result opens by itself
  const ended = useRef(onEnded)
  ended.current = onEnded
  // the switcher's active target uuid (empty = the first domain), kept in a ref so confirmRun
  // always dispatches against the current selection without re-creating the callback.
  const targetUuidRef = useRef('')
  targetUuidRef.current = targetUuid || ''

  const kindLabel = useCallback((kind) => t(KIND_KEYS[kind] || 'trig.kindQa'), [t])

  const stopPoll = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }, [])
  useEffect(() => stopPoll, [stopPoll]) // clear any pending poll on unmount

  const poll = useCallback(
    (taskUuid, kind, run, label) => {
      api
        .runStatus(taskUuid)
        .then((s) => {
          if (s.terminal) {
            const opened = follow.current === taskUuid && Boolean(ended.current && ended.current(taskUuid, kind))
            setToast((before) => ({
              phase: s.ok ? 'done' : 'error',
              kind,
              run,
              taskUuid,
              // The run REACHED a result (passed or failed) → offer the "View result" link either way. (A pre-run
              // start-rejection sets phase:'error' WITHOUT `result`, so it correctly shows no link.)
              result: !opened,
              // Never surface a raw error — use the backend's user-safe message, else a generic one.
              msg:
                s.ok && before && before.taskUuid === taskUuid && before.stopping
                  ? t('q.finishedFirst')
                  : s.ok
                    ? t('trig.done', { kind: label || kindLabel(kind) })
                    : [
                        s.safe_error || (s.error_code ? runCodeText(t, s.error_code) : t('trig.failed', { kind: label || kindLabel(kind) })),
                        kind === 'performance' && usedText(t, s.minutes),
                      ]
                        .filter(Boolean)
                        .join(' '),
            }))
            return
          }
          setToast((t2) => (t2 && t2.taskUuid === taskUuid ? { ...t2, phase: s.task_status === 'running' ? 'running' : 'queued' } : t2))
          polls.current += 1
          if (polls.current < MAX_POLLS) timer.current = setTimeout(() => poll(taskUuid, kind, run, label), POLL_MS)
        })
        .catch(() => {
          polls.current += 1
          if (polls.current < MAX_POLLS) timer.current = setTimeout(() => poll(taskUuid, kind, run, label), POLL_MS)
        })
    },
    [t, kindLabel],
  )

  const confirmRun = useCallback(
    (load, target, option) => {
      if (!pending) return
      const { kind, run, label, send } = { ...pending, ...option }
      const site = siteOf((targets.find((x) => x.uuid === (load?.target_uuid || target)) || {}).domain || option?.domain || pending.target)
      setPending(null)
      stopPoll()
      setToast({ phase: 'queued', kind, run, msg: t('trig.queuing') })
      const call = send ? send(load) : api.runStart(kind, run, target || targetUuidRef.current, undefined, load)
      call
        .then((r) => {
          if (r.status !== 'queued') {
            setToast({ phase: 'error', kind, run, msg: rejectMessage(r, t) })
            return
          }
          if (onStarted) onStarted(site, kind)
          follow.current = pending.follow ? r.task_uuid : ''
          polls.current = 0
          setToast({ phase: 'queued', kind, run, taskUuid: r.task_uuid, msg: t('trig.queued', { kind: label || kindLabel(kind) }) })
          poll(r.task_uuid, kind, run, label)
        })
        .catch((e) => {
          setToast({ phase: 'error', kind, run, msg: t('lib.notStarted', { error: requestErrText(t, e && e.message) }) })
        })
    },
    [pending, poll, stopPoll, t, kindLabel, targets, onStarted],
  )

  const confirmLocal = useCallback(
    (targetUrl, more, load) => {
      const { kind } = pending
      setPending(null)
      stopPoll()
      setToast({ phase: 'queued', kind, msg: t('trig.queuing') })
      const call =
        kind === 'suite'
          ? api.runSetStart('', targetUrl)
          : api.runStart(kind, '', '', { target_url: targetUrl, ...more, ...(load ? { load, confirm: true } : {}) })
      call
        .then((r) => {
          if (r.status !== 'queued') {
            setToast({ phase: 'error', kind, msg: runErrText(t, r.reason) })
            const host = targetHost(targetUrl)
            if (r.reason === 'ownership_unverified' && host && onNeedProof) {
              setToast(null) // the domains page names the reason
              onNeedProof(host)
            }
            return
          }
          if (onStarted) onStarted(siteOf(targetUrl), kind)
          follow.current = pending.follow ? r.task_uuid : ''
          if (kind === 'suite') {
            const n = (r.tasks || []).length
            setToast({ phase: 'done', kind, msg: n ? t('ov.suiteQueued', { n }) : t('ov.suiteOpen') })
            return
          }
          polls.current = 0
          setToast({ phase: 'queued', kind, taskUuid: r.task_uuid, msg: t('trig.queued', { kind: kindLabel(kind) }) })
          poll(r.task_uuid, kind, '')
        })
        .catch((e) => setToast({ phase: 'error', kind, msg: requestErrText(t, e && e.message) }))
    },
    [pending, poll, stopPoll, t, kindLabel, onNeedProof, onStarted],
  )

  const startRun = useCallback(
    (kind, opts) => {
      stopPoll()
      const o = opts || {}
      setPending({
        kind,
        run: o.run || '',
        target: o.target || o.domain || '',
        view,
        spec: o.spec || '',
        again: o.again || null,
        follow: Boolean(o.follow),
        pick: o.pick || null,
        targetUuid: o.targetUuid || '',
        section: o.section || '',
        label: o.label || '',
        ask: o.ask || '',
        send: o.send || null,
        Form: o.Form || null,
      })
    },
    [stopPoll, view],
  )

  const stopRun = useCallback((taskUuid) => {
    const mark = (stopping) => setToast((x) => (x && x.taskUuid === taskUuid ? { ...x, stopping } : x))
    mark(true)
    api
      .runCancel(taskUuid)
      .then((r) => {
        if (!['cancelled', 'cancelling'].includes(r && r.status)) mark(false)
      })
      .catch(() => mark(false))
  }, [])

  const closeToast = useCallback(() => {
    stopPoll()
    setToast(null)
  }, [stopPoll])

  const cancel = () => setPending(null)
  // option: what was chosen in a section with several things to start, null = only the kind of the button.
  // The website of a start: an earlier run started again and a saved test keep theirs, everything else runs on the one chosen on the page.
  const kept = Boolean(pending && (pending.again || pending.pick || pending.spec))
  const where = (kept && siteOf(pending.target)) || pending?.view || ''
  const current = targets.find((x) => (pending?.targetUuid ? x.uuid === pending.targetUuid : x.domain === where))
  const site = current?.uuid || pending?.targetUuid || targetUuid || ''
  const offered = current ? [current] : targets // a choice only while no website is chosen
  const dialog = (option, chooser) => {
    const p = { ...pending, view: where, targets: offered, targetUuid: site, chooser, ...(option || {}), target: option?.domain || pending.target }
    const confirm = (load, target) => confirmRun(load, target, option)
    if (p.Form) return <p.Form pending={p} onConfirm={confirm} onCancel={cancel} />
    if (local && !p.send) {
      return (
        <LocalRunModal
          pending={p}
          only={p.only}
          chooser={chooser}
          label={p.kind === 'suite' ? t('ov.suiteTitle') : p.section ? t('trig.start') : kindLabel(p.kind)}
          onConfirm={confirmLocal}
          onCancel={cancel}
          onOpenView={(to) => {
            setPending(null)
            onOpenView(to)
          }}
          start={startRun}
          onAddTest={
            onAddTest &&
            (() => {
              setPending(null)
              onAddTest()
            })
          }
          onAddPages={
            onAddPages &&
            ((domain) => {
              setPending(null)
              onAddPages(domain)
            })
          }
        />
      )
    }
    if (p.kind === 'performance')
      return <LoadRunModal pending={p} chooser={chooser} targets={offered} targetUuid={site} credit={credit} onConfirm={confirm} onCancel={cancel} />
    return (
      <ConfirmModal pending={p} chooser={chooser} targets={offered} targetUuid={site} onConfirm={(target) => confirm(undefined, target)} onCancel={cancel} />
    )
  }
  const ui = (
    <>
      {pending &&
        (pending.section ? (
          <StartOptions
            section={pending.section}
            local={local}
            targetUuid={site}
            domain={pending.target}
            view={where}
            pick={pending.pick}
            lists={Boolean(onAddPages)}
          >
            {dialog}
          </StartOptions>
        ) : (
          dialog(null, null)
        ))}
      {/* Always there: a screen reader only reads what changes inside a region it knows. */}
      <div role="status">{toast && <RunToast toast={toast} onViewResult={onViewResult} onStop={stopRun} onClose={closeToast} />}</div>
    </>
  )

  const showError = useCallback(
    (msg) => {
      stopPoll()
      setToast({ phase: 'error', msg })
    },
    [stopPoll],
  )

  // action: { label, onClick }, the way on.
  const showHint = useCallback(
    (msg, action) => {
      stopPoll()
      setToast({ phase: 'hint', msg, action })
    },
    [stopPoll],
  )

  return { startRun, showError, showHint, ui }
}

function ConfirmModal({ pending, chooser, targets, targetUuid, onConfirm, onCancel }) {
  const { t } = useLang()
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onCancel])
  const [chosen, setChosen] = useState(againTarget(targets, pending.target) || targetUuid || '')
  const title = t('trig.confirmTitle')
  // Runs go against the configured target site (target_domain) — not the dashboard itself.
  const target = (targets.find((x) => x.uuid === chosen) || {}).domain || pending.target || ''
  let body = target ? t('trig.confirmQaTarget', { target }) : t('trig.confirmQa')
  if (pending.ask) body = pending.ask
  else if (chooser) body = ''
  else if (KIND_KEYS[pending.kind]) body = t('trig.confirmKind', { kind: t(KIND_KEYS[pending.kind]) })
  return (
    <div className="sqa-modal-backdrop" onClick={onCancel} role="presentation">
      <div className="sqa-card sqa-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="sqa-card-header">
          <h2 className="h6 mb-0">{title}</h2>
        </div>
        <div className="sqa-card-body">
          {body && <p className="mb-2">{body}</p>}
          {pending.send ? (
            !pending.ask && target && <TargetField domain={target} />
          ) : (
            <TargetField targets={targets} domain={target} value={chosen} onChange={setChosen} />
          )}
          {chooser}
          {!pending.send && <PagesNote kind={pending.kind} targetUuid={chosen} />}
        </div>
        <div className="d-flex justify-content-end gap-2 p-3 pt-0">
          <button className="btn btn-outline-secondary btn-sm" onClick={onCancel}>
            {t('trig.cancel')}
          </button>
          <button className="btn btn-primary btn-sm" disabled={Boolean(pending.blocked)} onClick={() => onConfirm(chosen)}>
            {t('trig.confirmStart')}
          </button>
        </div>
      </div>
    </div>
  )
}

function RunToast({ toast, onViewResult, onStop, onClose }) {
  const { t } = useLang()
  // A running load test has its live view, which the message would cover. It comes back with the result.
  if (toast.kind === 'performance' && toast.phase === 'running') return null
  const running = toast.phase === 'queued' || toast.phase === 'running'
  const cls = toast.phase === 'error' ? 'sqa-toast--error' : toast.phase === 'done' ? 'sqa-toast--done' : toast.phase === 'hint' ? '' : 'sqa-toast--busy'
  return (
    <div className={'sqa-toast ' + cls}>
      <div className="d-flex align-items-start gap-2">
        <div className="flex-grow-1">
          <div className="fw-semibold small">
            {running && <span className="spinner-border spinner-border-sm me-2 align-middle" aria-hidden="true" />}
            {!running && (
              <i
                className={'bi me-2 ' + ({ error: 'bi-exclamation-triangle', hint: 'bi-info-circle' }[toast.phase] || 'bi-check-circle')}
                aria-hidden="true"
              ></i>
            )}
            {toast.msg}
          </div>
          {toast.action && (
            <button
              type="button"
              className="btn btn-sm btn-primary mt-2"
              onClick={() => {
                onClose()
                toast.action.onClick()
              }}
            >
              {toast.action.label}
            </button>
          )}
          {running && toast.taskUuid && (
            <div className="d-flex flex-wrap gap-2 mt-2">
              {onViewResult && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-success"
                  onClick={() => {
                    onViewResult(toast.taskUuid, toast.kind)
                    window.scrollTo(0, 0)
                  }}
                >
                  <i className="bi bi-arrow-right" aria-hidden="true"></i> {t('trig.openRun')}
                </button>
              )}
              <StopRun onStop={() => onStop(toast.taskUuid)} stopping={toast.stopping} />
            </div>
          )}
          {toast.result && onViewResult && (
            // Every completed run — passed OR failed — links to its result so the failure info is reachable.
            <button
              className="btn btn-link btn-sm p-0 mt-1"
              onClick={() => {
                onViewResult(toast.taskUuid, toast.kind)
                onClose()
              }}
            >
              {t('trig.viewResult')}
            </button>
          )}
        </div>
        <button className="btn-close" aria-label={t('nav.close')} onClick={onClose} />
      </div>
    </div>
  )
}
