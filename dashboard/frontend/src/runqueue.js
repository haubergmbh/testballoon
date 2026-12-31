import { runCodeText } from './runerror.js'

const OPEN = new Set(['queued', 'dispatched', 'running'])
const ENDED = new Set(['failed', 'error', 'timed_out', 'cancelled']) // over, often without a result

// Tasks of one section, or of all with kind 'all'. QA also holds the companion test, which has its own kind.
export function tasksOf(tasks, kind) {
  const own = tasks.filter((r) => kind === 'all' || r.kind === kind || (kind === 'qa' && r.kind === 'scope'))
  const inState = (states) => own.filter((r) => states.has(String(r.status || '').toLowerCase()))
  return { open: inState(OPEN), ended: inState(ENDED) }
}

// Why a test ended without a result, in the language of the user. A stopped one needs no reason, its state says it.
export function endReason(t, task) {
  if (String(task.status || '').toLowerCase() === 'cancelled') return ''
  return task.safe_error || (task.error_code ? runCodeText(t, task.error_code) : t('err.failedChecks'))
}

// Ids of runs that were open at the last poll and are not any more, i.e. finished or cancelled in between.
export function leftQueue(prevIds, openRuns) {
  const open = new Set(openRuns.map((r) => r.task_uuid))
  return prevIds.filter((id) => !open.has(id))
}

// The run that was complete before its stop arrived, so it has a full result. asked: ids of the tests the user stopped.
// A load test is left out: stopped, it may still bring the values measured so far.
export function finishedFirst(asked, runs) {
  return runs.find((r) => asked.has(r.run_uuid) && r.suite !== 'load' && r.status !== 'cancelled') || null
}

// Tasks without a result. The result reaches the dashboard shortly before the task is reported as finished.
export function withoutResult(tasks, resultIds) {
  return tasks.filter((r) => !resultIds.has(r.task_uuid))
}
