import { useLang } from '../i18n.js'
import { endReason } from '../runqueue.js'
import { taskRun, testLabel } from '../runtests.js'
import { fmtDateTime, parseTs } from '../time.js'
import { canIn } from '../access.js'
import { hasRuns, sectionOf } from '../routes.js'
import { areaOf } from '../areas.js'
import AreaMark from './AreaMark.jsx'
import { RunStatus, RunTime, RunVerdict, StopRun, WaitReason } from './RunsTable.jsx'
import { IconButton, TableCard } from './tablekit.jsx'
import useRunQueue from './useRunQueue.js'

const RECENT = 5
const timeOf = (r) => {
  const { date } = parseTs(r.created_at)
  return date ? date.getTime() : 0
}

// The queue of all sections on the overview: waiting and running tests first, then the newest finished ones.
// A test that failed or was stopped before it delivered a result has only its task; a failed one shows the reason.
// A finished test opens its result or, without one, its log, a waiting or running one its section, where a load test shows its live view.
export default function QueueOverview({ runs, onFinished, onOpen, access = null }) {
  const { t } = useLang()
  const queue = useRunQueue({ kind: 'all', runs, onFinished })
  const recent = [
    ...runs.map((r) => ({ ...r, reason: '' })),
    ...queue.ended.map((r) => ({
      id: 'task-' + r.task_uuid,
      run_uuid: r.fixed ? '' : r.task_uuid,
      ...taskRun(r),
      status: r.status,
      created_at: r.created,
      reason: endReason(t, r),
    })),
  ]
    .sort((a, b) => timeOf(b) - timeOf(a))
    .slice(0, RECENT)

  const row = ({ key, kind, label, status, run, time, reason = '', hidden = false, open, openLabel, cancel }) => (
    // The whole row reacts to the mouse; the keyboard has the magnifier.
    <tr key={key} className={'sqa-run-row' + (hidden ? ' sqa-row-hidden' : '') + (open ? ' sqa-row-click' : '')} onClick={open}>
      <td>
        <span className="d-inline-flex align-items-center gap-2">
          <AreaMark name={kind} />
          {label}
        </span>
      </td>
      <td>
        {run ? <RunVerdict run={run} /> : <RunStatus status={status} />}
        {reason && <span className="small d-block">{reason}</span>}
      </td>
      <td>
        <RunTime value={time} />
      </td>
      <td className="sqa-row-actions" onClick={(e) => e.stopPropagation()}>
        {cancel}
        {open && <IconButton icon="bi-search" label={`${openLabel} — ${label}, ${fmtDateTime(time)}`} onClick={open} />}
      </td>
    </tr>
  )
  const waitingRow = (task) => {
    const section = areaOf(task.kind)
    return row({
      key: task.task_uuid,
      kind: task.kind,
      label: testLabel(taskRun(task), t),
      status: task.status,
      time: task.created,
      reason: (task.line || task.waiting_for?.length > 0) && <WaitReason task={task} />,
      open: hasRuns(section) && canIn(access, section) ? () => onOpen(section) : undefined,
      openLabel: t('q.openSection'),
      cancel: canIn(access, task.kind, 'execute') && (
        <StopRun onStop={() => queue.cancel(task.task_uuid)} stopping={task.cancelling || queue.busy === task.task_uuid} />
      ),
    })
  }
  const recentRow = (r) => {
    const section = sectionOf(r.suite)
    return row({
      key: r.id,
      kind: r.suite,
      label: testLabel(r, t),
      run: r,
      time: r.created_at,
      reason: r.reason,
      hidden: r.hidden,
      open: r.run_uuid && hasRuns(section) && canIn(access, section) ? () => onOpen(section, r.run_uuid) : undefined,
      openLabel: t('q.openResult'),
    })
  }
  return (
    <TableCard title={t('q.overview')} hint={queue.waiting.length ? '' : t('q.noOpen')}>
      {queue.note && (
        <div className={`alert alert-${queue.note.cls} py-2 small mx-3`} role="alert">
          {queue.note.text}
        </div>
      )}
      {queue.waiting.length + recent.length > 0 && (
        <table className="sqa-table sqa-stack">
          <thead>
            <tr>
              <th scope="col">{t('sort.suite')}</th>
              <th scope="col">{t('sort.status')}</th>
              <th scope="col">{t('sort.time')}</th>
              <td></td>
            </tr>
          </thead>
          <tbody>
            {queue.waiting.map(waitingRow)}
            {recent.map(recentRow)}
          </tbody>
        </table>
      )}
    </TableCard>
  )
}
