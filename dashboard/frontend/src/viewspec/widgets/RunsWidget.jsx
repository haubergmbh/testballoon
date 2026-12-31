import { useCallback, useEffect, useMemo, useState } from 'react'
import DeleteRunsDialog from '../../components/DeleteRunsDialog.jsx'
import LastRun, { NoRun } from '../../components/LastRun.jsx'
import LoadLive from '../../components/LoadLive.jsx'
import RunNav from '../../components/RunNav.jsx'
import RunsTable from '../../components/RunsTable.jsx'
import useRunQueue from '../../components/useRunQueue.js'
import { useLang } from '../../i18n.js'
import { endReason } from '../../runqueue.js'

// Start page of a section: the last run, or the live view of a load test, then every waiting, running and finished test.
// ctx.open: the run_uuid of an opened run, only its tile stays here; its result follows below. list: only the runs, for the report about a section.
export default function RunsWidget({ opts, ctx }) {
  const { t } = useLang()
  const kind = (opts && opts.kind) || ''
  const only = Boolean(opts && opts.list)
  const queue = useRunQueue({ kind, suite: ctx.suite, runs: ctx.runs, onFinished: ctx.fetchRuns })

  // The live view stays after the end of the test until the page is left or another test starts.
  const [liveRun, setLiveRun] = useState('')
  const openRun = kind === 'performance' && queue.open.length ? queue.open[0].task_uuid : ''
  useEffect(() => {
    if (openRun) setLiveRun(openRun)
  }, [openRun])
  const stored = ctx.runs.find((r) => r.run_uuid === liveRun)

  // A test that failed or was stopped before it delivered a result has no run, only its task.
  const endedKey = queue.ended.map((r) => r.task_uuid).join(',')
  const rows = useMemo(
    () => [
      ...ctx.runs,
      ...queue.ended.map((r) => ({
        id: 'task-' + r.task_uuid,
        run_uuid: r.task_uuid,
        suite: r.kind,
        status: r.status,
        created_at: r.created,
        taskOnly: true,
        fixed: Boolean(r.fixed),
        minutes: r.minutes,
        reason: endReason(t, r),
      })),
    ],
    [ctx.runs, endedKey, t],
  ) // eslint-disable-line react-hooks/exhaustive-deps -- endedKey stands for queue.ended

  const [deleting, setDeleting] = useState(null) // { runs: [run_uuid], done } while the dialog asks
  const closeDialog = useCallback(() => setDeleting(null), [])
  const deleted = (uuids) => {
    setDeleting(null)
    if (deleting.done) deleting.done()
    queue.drop(uuids)
    ctx.onRunsDeleted(uuids)
  }

  const newest = ctx.runs.find((r) => !r.hidden)
  // An open run takes the place of the last one, also of the live view.
  const open = !only && Boolean(ctx.open)
  const tile = open ? ctx.runs.find((r) => r.run_uuid === ctx.open) || ctx.selected : !only && !liveRun && newest
  const empty = !only && !liveRun && !rows.length && !queue.waiting.length
  const notice = (
    <>
      {queue.note && (
        <div className={`alert alert-${queue.note.cls} py-2 small mx-3`} role="alert">
          {queue.note.text}
        </div>
      )}
    </>
  )
  if (empty && !open && (ctx.loading || !queue.ready))
    return (
      <p className="sqa-muted" role="status">
        {t('runs.loading')}
      </p>
    )

  const hidden = ctx.sites.reduce((n, s) => n + (!ctx.site || s.site === ctx.site ? s.hidden : 0), 0)
  return (
    <>
      {open && <RunNav runs={rows.filter((r) => r.run_uuid && !(r.taskOnly && r.fixed))} open={ctx.open} onOpen={ctx.onSelect} onAll={ctx.onClose} />}
      {!open && empty && !ctx.includeHidden && (
        <>
          {notice}
          {/* The note about the missing domain on top of the page says enough. */}
          {(!ctx.noDomain || hidden > 0) && <NoRun section={ctx.suite} site={ctx.site} hidden={hidden} onHidden={() => ctx.setIncludeHidden(true)} />}
        </>
      )}
      {!only && !open && liveRun && (
        <LoadLive
          run={liveRun}
          onStop={ctx.canAct ? queue.cancel : undefined}
          onAgain={ctx.onAgain && (() => ctx.onAgain({ run_uuid: liveRun, suite: 'load' }))}
          readOnly={ctx.readOnly}
          onView={stored && (() => ctx.onSelect(stored))}
        />
      )}
      {tile && (
        <LastRun
          section={ctx.suite}
          run={tile}
          runs={ctx.runs}
          rev={ctx.findingsRev}
          older={Boolean(newest && tile.created_at < newest.created_at)}
          onOpen={ctx.onSelect}
          open={open}
          onAgain={ctx.onAgain}
          onCompare={ctx.onCompare}
        >
          {open && ctx.runMenus}
        </LastRun>
      )}
      {!open && (!empty || ctx.includeHidden) && (
        <RunsTable
          title={t('runs.title')}
          runs={rows}
          showAddress={!ctx.site}
          waiting={queue.waiting}
          onCancel={ctx.canAct ? queue.cancel : null}
          cancelling={queue.busy}
          onSelect={ctx.onSelect}
          onExport={ctx.onExportRun}
          onHide={ctx.onHideRun}
          onRestore={ctx.onRestoreRun}
          onAgain={ctx.onAgain}
          onDelete={ctx.onRunsDeleted && ((uuids, done) => setDeleting({ runs: uuids, done }))}
          readOnly={ctx.readOnly}
          menu={[
            { icon: 'bi-eye', label: t('runs.showHidden'), pressed: ctx.includeHidden, onClick: () => ctx.setIncludeHidden(!ctx.includeHidden) },
            { icon: 'bi-download', label: t('runs.exportCsv'), disabled: !ctx.runs.length, onClick: ctx.exportCsv },
          ]}
          notice={notice}
        />
      )}
      {deleting && <DeleteRunsDialog runs={deleting.runs} onClose={closeDialog} onDone={deleted} />}
    </>
  )
}
