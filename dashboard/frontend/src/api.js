// Client of the API in server.py. The session cookie signs in; writes also send a header that a form on another site cannot
// set (CSRF).
import { errorCode } from './errors.js'
import { learnZones, placeRows } from './zones.js'

const base = import.meta.env.BASE_URL

function qs(o) {
  const parts = Object.entries(o)
    .filter(([, v]) => v !== '' && v != null)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
  return parts.length ? '?' + parts.join('&') : ''
}

// The one handler for ANY 401 (session expired). The app registers it and signs the user out.
let unauthorizedHandler = null
export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = typeof fn === 'function' ? fn : null
}

function unauthorized() {
  const err = new Error('not authenticated')
  err.code = 401
  if (unauthorizedHandler) {
    try {
      unauthorizedHandler()
    } catch (e) {
      /* never let the handler mask the original error */
    }
  }
  return err
}

// For code that calls fetch() itself: same 401 handling as get()/post().
export function checkSession(res) {
  if (res.status === 401) throw unauthorized()
  return res
}

async function httpError(res) {
  const body = await res.json().catch(() => null)
  return new Error(errorCode(res.status, body))
}

async function get(path) {
  const res = await fetch(base + path, { credentials: 'same-origin' })
  checkSession(res)
  if (!res.ok) throw await httpError(res)
  const data = await res.json()
  if (data && data.error) throw new Error(data.error)
  return data
}

async function post(path, body) {
  const res = await fetch(base + path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-SQA-CSRF': '1' },
    body: JSON.stringify(body || {}),
  })
  checkSession(res)
  if (!res.ok) throw await httpError(res)
  const data = await res.json()
  if (data && data.error) throw new Error(data.error)
  return data
}

// For plugins (plugins.js): own endpoints with the same session handling and CSRF header.
export const request = {
  get: (path) => get(path.replace(/^\//, '')),
  post: (path, body) => post(path.replace(/^\//, ''), body),
}

// Same-origin URL of one screenshot's bytes — used directly as an <img src> / fetched
// for the pixel-diff. The session cookie authorises it; the server resolves + validates the key by id.
export function screenshotUrl(id, thumb, includeHidden) {
  const q = []
  if (thumb) q.push('thumb=1')
  if (includeHidden) q.push('include_hidden=1') // needed to serve a soft-hidden screen's bytes (Show hidden)
  return base + 'api/screenshot/' + encodeURIComponent(id) + (q.length ? '?' + q.join('&') : '')
}

// {status, result} of the ignore endpoints → result, or an error with the reason.
function done(r) {
  if (r.status !== 'ok') throw new Error(r.reason || 'error')
  return r.result
}

// The file with all results; the session cookie authorises it.
export const resultsUrl = base + 'api/results/download'

export const api = {
  runs: (params = {}) => get('api/qa-runs' + qs(params)),
  // The websites with runs of a section ('' = all): [{ site, runs, hidden, last }], latest first; also the proven domains without one.
  sites: (suite) => get('api/sites' + qs({ suite })),
  // the configured domains (switcher source) — [{uuid,domain,label,
  // app_type,internal}]. Distinct from sites() (seen in past runs). Best-effort.
  sqaTargets: () => get('api/sqa-targets'),
  checks: (run) => get('api/checks' + qs({ run })),
  findings: (run, includeHidden) => get('api/findings' + qs({ run, include_hidden: includeHidden ? 1 : '' })),
  // AI evaluations of a run: [{id, verdict, summary_md, model, tokens_*, ...}].
  aiEval: (run, includeHidden) => get('api/ai_eval' + qs({ run, include_hidden: includeHidden ? 1 : '' })),
  // The user's own AI provider: the key is only ever sent, never read back.
  aiConnection: () => get('api/ai/connection'),
  aiSave: (form) => post('api/ai/connection', form),
  aiTest: (form) => post('api/ai/test', form),
  aiDelete: () => post('api/ai/delete'),
  aiProgress: (job) => get('api/ai/progress' + qs({ job })),
  aiEvaluate: (run, lang) => post('api/ai/evaluate', { run, lang }),
  // Own AI instructions per section; text null = back to the default.
  aiPrompts: (lang) => get('api/ai/prompts' + qs({ lang })),
  aiPromptSave: (area, text) => post('api/ai/prompts', { area, text }),
  // Playwright traces for a run: [{id, label}] → "View trace" opens the bundled viewer.
  traces: (run) => get('api/traces' + qs({ run })),
  // Up to 5 run UUIDs; server preserves order (first = baseline). Returns { runs: [...] }.
  compare: (uuids) => get('api/compare' + qs({ runs: (uuids || []).join(',') })),
  // Saved comparisons; runs = the summaries of the compared runs by uuid.
  compareList: (section, includeHidden) => get('api/compare/list' + qs({ section, include_hidden: includeHidden ? 1 : '' })),
  compareSaved: (uuid) => get('api/compare/saved' + qs({ uuid })),
  compareSave: (form) => post('api/compare/save', form),
  // Screenshot metadata for one run's gallery (keys never returned; has_thumb boolean instead).
  screenshots: (run, includeHidden, kind) => get('api/screenshots' + qs({ run, kind: kind || '', include_hidden: includeHidden ? 1 : '' })),
  // Cross-run visual compare: pairs by group_key. Returns { runs, groups:[{group_key,page_url,shots,status}] }.
  compareScreenshots: (uuids, kind, includeHidden) =>
    get(
      'api/screenshots/compare' +
        qs({
          runs: (uuids || []).join(','),
          kind: kind || '',
          include_hidden: includeHidden ? 1 : '',
        }),
    ),
  // Delete runs for good: first what would go, then really. runsDeleted: what is left of them, for admins.
  runDeletePlan: (runs) => post('api/run/delete', { runs }).then(done),
  runDelete: (runs) => post('api/run/delete', { runs, confirm: true }).then(done),
  runsDeleted: () => get('api/run/deleted').then(done),
  // Reversible soft-hide / restore.
  hide: (scope, ids, reason) => post('api/hide', { scope, ids, reason: reason || '' }),
  unhide: (scope, ids) => post('api/unhide', { scope, ids }),
  monitor: (withDomains = false) => get('api/monitor' + (withDomains === true ? '?domains=1' : '')),
  monitorHistory: (uuid, range) => get('api/monitor/history' + qs({ uuid, range })),
  monitorSave: (check) => post('api/monitor/save', check),
  monitorPause: (uuid, paused) => post('api/monitor/pause', { uuid, paused }),
  // The weekly test: { available, plan, domains, specs, kinds, now }.
  weekly: () => get('api/weekly'),
  weeklySave: (plan) => post('api/weekly/save', plan),
  weeklyDelete: () => post('api/weekly/delete'),
  pages: () => get('api/pages'),
  pagesAdd: (text, domain) => post('api/pages/add', { text, domain }),
  pagesActive: (urls, active) => post('api/pages/active', { urls, active }),
  pagesExclude: (domain, text) => post('api/pages/exclude', { domain, text }),
  pagesRemove: (urls) => post('api/pages/remove', { urls }),
  // Paired websites and their versions; what = create | remove | settings.
  pairings: () => get('api/pairing'),
  pairingChange: (what, domain, more) => post('api/pairing/' + what, { domain, ...more }),
  versions: () => get('api/versions'),
  notices: () => get('api/notify/settings'),
  noticeChange: (what, body) => post('api/notify/' + what, body), // add | resend | remove
  monitorDelete: (uuid) => post('api/monitor/delete', { uuid }),
  // Findings ignored from now on: on their pages or on the whole site, until taken back.
  ignoreList: (section) => get('api/ignore/list' + qs({ section })).then(done),
  ignore: (ids, wholeSite, reason) => post('api/ignore', { ids, whole_site: wholeSite, reason }).then(done),
  ignoreUndo: (uuid) => post('api/ignore/undo', { uuid }).then(done),
  // Per-page review annotation (rich-text note + vector markup), one per run+page.
  annotation: (run, group) => get('api/annotation' + qs({ run, group })),
  annotations: (run) => get('api/annotations' + qs({ run })),
  saveAnnotation: (run, group, noteHtml, markup) => post('api/annotation', { run, group, note_html: noteHtml || '', markup: markup || [] }),
  config: () => get('api/config'),
  renewSession: () => post('api/session/renew'),
  news: () => get('api/news'),
  timezoneSave: (timezone) => post('api/timezone', { timezone }),
  engine: () => get('api/engine'),
  engineChange: (what, body = {}) => post('api/engine/' + what, body),
  registration: () => get('api/registration'),
  registrationSave: (form) => post('api/registration/save', form),
  registrationUsage: (on) => post('api/registration/usage', { on }),
  registrationDelete: () => post('api/registration/delete', {}),
  // Start a run → returns { task_uuid }; poll runStatus until terminal to raise the completion notification.
  // targetUuid aims the run at the switcher's active target (omitted = the first domain).
  // local (own runner): { target_url, spec_uuid?, suite?, pages? }.
  // load = values of a load test for this run only: { threads, rampup, duration, zone, plan? } (plan = a recording).
  runStart: (kind, run, targetUuid, local, load) =>
    post(
      'api/run/start',
      local
        ? { kind, ...local }
        : {
            kind,
            run: run || '',
            ...(targetUuid ? { target_uuid: targetUuid } : {}),
            ...(load ? { load, confirm: true } : {}), // the dialog asked for it
          },
    ),
  // Zones for a load test; [] = the start with one zone.
  loadZones: () =>
    get('api/load/zones').then((r) => {
      learnZones(r.zones)
      return { ...r, zones: r.zones || [] }
    }), // db/cloudlib.py: start_choice()
  loadPlace: (run, place, of = 'site') => post('api/load/place', { run, place, of }),
  loadContinue: (run, sources) => post('api/load/continue', { run, sources }),
  runSteps: (run, after) => get('api/run/steps' + qs({ run, after })),
  loadLive: (run, after) =>
    get('api/load/live' + qs({ run, after })).then((r) => {
      learnZones(placeRows(r.params?.places), true)
      return r
    }),
  // Starts every check of a website at once: { status, app_type, tasks: [{kind, task_uuid}], skipped: [{kind, reason}] }.
  runSetStart: (targetUuid, targetUrl) =>
    post('api/run-set/start', targetUrl ? { target_url: targetUrl } : { ...(targetUuid ? { target_uuid: targetUuid } : {}) }),
  runStatus: (taskUuid) => post('api/run/status', { task_uuid: taskUuid }),
  // The newest and all open runs of the queue, open ones first: { runs: [{task_uuid, kind, status, created, safe_error?}] }.
  runList: () => post('api/run/list', {}),
  // Cancel a queued/dispatched (best-effort running) run. → { status } | { reason }.
  runCancel: (taskUuid) => post('api/run/cancel', { task_uuid: taskUuid }),
  // Test library: stored in this dashboard. specs(archived) → list; specArchive/specRestore move a test, specDelete removes it for good.
  // load = the recorded load tests instead of the Playwright tests.
  specs: (archived = false, load = false) => post('api/spec/list', { ...(archived ? { archived: true } : {}), ...(load ? { kind: 'load' } : {}) }),
  specRun: (uuid) => post('api/spec/run', { spec_uuid: uuid }),
  // Docker services with their container values.
  status: () => get('api/status'),
  // Own runner: jobs + domain proofs.
  runnerJobs: () => post('api/runner/jobs'),
  runnerCancel: (uuid) => post('api/runner/cancel', { uuid }),
  // fresh: proofs older than the cache window are looked for again first.
  targetList: (fresh = false) => post('api/target/list', fresh ? { fresh: true } : {}),
  targetToken: (domain) => post('api/target/token', { domain }),
  targetVerify: (domain) => post('api/target/verify', { domain }),
  targetRemove: (domain) => post('api/target/remove', { domain }),
  specUpdate: (uuid, name, description, identities) =>
    post('api/spec/update', {
      spec_uuid: uuid,
      name,
      ...(typeof description === 'string' ? { description } : {}),
      // Only sent when given, so renaming keeps the stored logins of the test.
      ...(Array.isArray(identities) ? { identities } : {}),
    }),
  specScreenshots: (uuid, on) => post('api/spec/update', { spec_uuid: uuid, screenshots: on }),
  specArchive: (uuid) => post('api/spec/delete', { spec_uuid: uuid }),
  specRestore: (uuid) => post('api/spec/restore', { spec_uuid: uuid }),
  specDelete: (uuid) => post('api/spec/purge', { spec_uuid: uuid }),
  // duplicate → a copy; export → fetch the bundle (name/kind/target/spec) for a
  // client-side .json download; import → upload a parsed .json (name + spec text).
  specDuplicate: (uuid, lang) => post('api/spec/duplicate', { spec_uuid: uuid, lang }),
  specExport: (uuid) => post('api/spec/export', { spec_uuid: uuid }),
  specImport: (name, spec) => post('api/spec/import', { name, spec }),
  loadPlan: (name, jmx, files) => post('api/spec/plan', { name, jmx, files }), // a JMeter plan with its data files
  specTemplates: (lang) => post('api/spec/templates', { lang }),
  // The settings of the tests, one kind per call.
  // targetUuid reads/writes the active target's per-kind config (omitted = the first domain).
  sqaConfigRead: (kind, targetUuid) => post('api/sqa-config/read', { kind, ...(targetUuid ? { target_uuid: targetUuid } : {}) }),
  sqaConfigWrite: (kind, config, targetUuid) =>
    post('api/sqa-config/write', { kind, config: config || {}, ...(targetUuid ? { target_uuid: targetUuid } : {}) }),
  // Stored logins for the tests. A password is only ever sent, never read back.
  sqaCredList: () => post('api/sqa-cred/list', {}),
  sqaCredWrite: (label, username, password, targetApp, domain) =>
    post('api/sqa-cred/write', { label, username: username || '', password: password || '', target_app: targetApp || '', domain: domain || '' }),
  sqaCredDelete: (label) => post('api/sqa-cred/delete', { label }),
}
