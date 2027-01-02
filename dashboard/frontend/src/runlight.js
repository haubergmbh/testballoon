// Traffic light of a run in a list, by the same rules as its result page. Pure.
import { a11yResult, securityResult } from './findingsresult.js'
import { sectionOf } from './routes.js'
import { loadResult, qaResult } from './runresult.js'
import { seoResult } from './seoresult.js'

const LIGHTS = { smoke: qaResult, load: loadResult, security: securityResult, accessibility: a11yResult, lighthouse: seoResult }

// ok, warn or down; '' when the run has no verdict, so its status is the better word. run.deciding: the kinds of its findings, null = none.
export function lightOf(run) {
  const result = LIGHTS[sectionOf(run.suite)]
  if (!result || !('deciding' in run) || !['passed', 'failed'].includes(run.status)) return ''
  const { state } = result(run, run.deciding || [])
  return ['ok', 'warn', 'down'].includes(state) ? state : ''
}
