import { targetHost } from './errors.js'
import { areaOf } from './areas.js'
import { runAddress } from './site.js'

// "Start again": the start dialog with the values of an earlier run; the user still confirms.
const KINDS = { smoke: 'qa', load: 'performance', security: 'security', accessibility: 'accessibility', lighthouse: 'lighthouse' }

export const againKind = (run) => KINDS[areaOf(run.suite)] || ''
export const canAgain = (run) => Boolean(run.run_uuid && againKind(run) && (!run.taskOnly || areaOf(run.suite) === 'load')) // a task alone does not know its address

// The choice of the earlier run (run.choice of the server) for StartOptions, which takes the option that names it in `starts`.
// shots: false = without pictures. sure: false = the dialog asks to check the choice, because the run does not know it (any more) or not all of it.
const WHOLE = ['saved', 'pages', 'standard', 'active', 'gentle']
export function againPick(choice, capture) {
  const [what, spec = ''] = String(choice || '').split(':')
  return { what, spec, shots: capture !== 'false', sure: WHOLE.includes(what) }
}

// { kind, opts } for startRun. values: the live view of a load test (api.loadLive), which knows what it was started with.
export function againStart(run, values) {
  const kind = againKind(run)
  if (kind === 'performance') return { kind, opts: { target: values.target, spec: values.params.plan || '', again: values.params } }
  const whole = run.suite === 'basecheck' || (['accessibility', 'lighthouse'].includes(kind) && !run.choice) // only one thing to start
  return { kind, opts: { target: runAddress(run), ...(whole ? {} : { section: areaOf(run.suite), pick: againPick(run.choice, run.capture) }) } }
}

// The domain of the dashboard a run tested, '' when it is not there any more.
export const againTarget = (targets, target) => (targets.find((x) => targetHost(x.domain) === targetHost(target)) || {}).uuid || ''
