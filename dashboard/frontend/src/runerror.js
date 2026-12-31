// Texts for reason codes. Free text of an error never reaches the page.
import { optionalText } from './texts.js'

function lookup(t, prefix, code) {
  return optionalText(t, prefix + (code || 'error'))
}

// Reasons for not starting a run.
const START_KEYS = {
  gate: 'trig.errGate',
  duplicate: 'trig.errDuplicate',
  no_zone: 'trig.errNoZone',
  bad_load: 'trig.errBadLoad',
  recording_notfound: 'trig.errNoRecording',
  bad_recording: 'trig.errBadRecording',
  no_credit: 'trig.errGate',
}

export function startErrText(t, code) {
  return Object.hasOwn(START_KEYS, code) ? t(START_KEYS[code]) : lookup(t, 'run.err.', code) || t('trig.errStart')
}

// A failed request (thrown by api.js): a code of the server, "HTTP <status>", or the browser's own text when nothing
// answered. start_failed and write_failed are the dashboard's codes for "no answer".
const NO_ANSWER = /^(HTTP 50[234]|(start|write|read|list|status|cancel|ticket)_failed)$/

export function requestErrText(t, code) {
  const known = Object.hasOwn(START_KEYS, code) ? t(START_KEYS[code]) : lookup(t, 'run.err.', code)
  if (known) return known
  if (NO_ANSWER.test(code) || !/^([a-z][a-z0-9_]*|HTTP \d+)$/.test(code || '')) return t('run.err.noAnswer')
  return t('run.err.code', { code })
}

// Why a run was not started (or a domain call failed).
export function runErrText(t, code) {
  return lookup(t, 'run.err.', code) || t('run.err.other', { code: code || 'error' })
}

// Why a started job ended without a result.
export function runCodeText(t, code) {
  return lookup(t, 'run.code.', code) || lookup(t, 'run.err.', code) || t('run.code.module_failed')
}

// Why saving, testing or using the user's AI provider failed.
export function aiErrText(t, code) {
  return lookup(t, 'ai.err.', code) || t('ai.err.ai_failed')
}
