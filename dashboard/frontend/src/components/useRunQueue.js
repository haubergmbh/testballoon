import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api.js'
import { useLang } from '../i18n.js'
import { finishedFirst, leftQueue, tasksOf, withoutResult } from '../runqueue.js'

const POLL_MS = 6000

// Tests of one section (or of all, kind 'all') that wait or run, and those that failed or were stopped before they delivered a result. Both come
// from the task list; everything with a result is in the runs list already. Without a task list both stay empty.
export default function useRunQueue({ kind, suite, runs, onFinished }) {
  const { t } = useLang()
  const [open, setOpen] = useState([])
  const [ended, setEnded] = useState([])
  const [stored, setStored] = useState({ ids: '', known: null }) // ended tasks whose run exists, but is hidden or filtered out
  const [polled, setPolled] = useState(false)
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState(null) // { text, cls }
  const openIds = useRef([]) // open tests of the last successful poll
  const asked = useRef(new Set()) // tests stopped here
  const finished = useRef(onFinished)
  finished.current = onFinished

  useEffect(() => {
    if (!kind) return undefined
    let alive = true
    const refresh = () =>
      api
        .runList()
        .then((res) => {
          if (!alive) return
          const tasks = tasksOf(Array.isArray(res) ? res : (res && res.runs) || [], kind)
          setOpen(tasks.open)
          setEnded(tasks.ended)
          // A finished test leaves this list; its result comes with the runs, so load those again.
          if (leftQueue(openIds.current, tasks.open).length && finished.current) finished.current()
          openIds.current = tasks.open.map((r) => r.task_uuid)
        })
        .catch(() => {
          if (alive) {
            setOpen([])
            setEnded([])
          }
        })
        .finally(() => {
          if (alive) setPolled(true)
        })
    refresh()
    const timer = setInterval(refresh, POLL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [kind])

  const shown = useMemo(() => new Set(runs.map((r) => r.run_uuid)), [runs])
  useEffect(() => {
    const run = finishedFirst(asked.current, runs)
    if (!run) return
    asked.current.delete(run.run_uuid)
    setNote({ text: t('q.finishedFirst'), cls: 'info' })
  }, [runs, t])
  const missing = withoutResult(ended, shown)
  const ids = missing.map((r) => r.task_uuid).join(',')
  useEffect(() => {
    if (!ids) return undefined
    let alive = true
    api
      .runs({ suite, include_hidden: 1, limit: 200 })
      .then((rows) => {
        if (alive) setStored({ ids, known: new Set((rows || []).map((r) => r.run_uuid)) })
      })
      .catch(() => {
        if (alive) setStored({ ids, known: null })
      })
    return () => {
      alive = false
    }
  }, [ids, suite])

  const cancel = useCallback(
    (taskUuid) => {
      setBusy(taskUuid)
      setNote(null)
      return api
        .runCancel(taskUuid)
        .then((r) => {
          const status = r && r.status
          if (status === 'cancelling' || status === 'cancelled') asked.current.add(taskUuid)
          // A running test ends a few seconds later and stays in the list until then.
          if (status === 'cancelling') setOpen((rows) => rows.map((x) => (x.task_uuid === taskUuid ? { ...x, cancelling: true } : x)))
          else if (status === 'cancelled') {
            const stopped = open.find((x) => x.task_uuid === taskUuid)
            setOpen((rows) => rows.filter((x) => x.task_uuid !== taskUuid))
            if (stopped) setEnded((rows) => [{ ...stopped, status: 'cancelled' }, ...rows.filter((x) => x.task_uuid !== taskUuid)])
          } else
            setNote({ text: t(r && r.reason === 'not_cancellable' ? 'q.ended' : 'q.stopFail'), cls: r && r.reason === 'not_cancellable' ? 'info' : 'warning' })
          return status === 'cancelling' || status === 'cancelled'
        })
        .catch(() => {
          setNote({ text: t('q.stopFail'), cls: 'warning' })
          return false
        })
        .finally(() => setBusy(''))
    },
    [t, open],
  )

  // Deleted tests leave the list at once, not with the next poll.
  const drop = useCallback((uuids) => setEnded((rows) => rows.filter((r) => !uuids.includes(r.task_uuid))), [])

  return {
    open,
    drop,
    ready: !kind || (polled && (!ids || stored.ids === ids)), // false until it is known whether a test waits or failed
    waiting: withoutResult(open, shown),
    ended: stored.ids === ids && stored.known ? withoutResult(missing, stored.known) : [],
    cancel,
    busy,
    note,
  }
}
