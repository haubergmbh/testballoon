// Addresses of the dashboard: one path per section, one per run (<section>/runs/<run_uuid>), the saved comparisons
// (<section>/compare) and one per comparison (<section>/compare/<uuid>). The server serves the
// SPA for every such path (server.py is_page_path). The language is ?lang=de|en (i18n.js), not part of the path.
const PATHS = {
  '': '/',
  smoke: '/qa',
  'settings-smoke': '/qa/settings',
  load: '/loadtest',
  'settings-load': '/loadtest/settings',
  security: '/security',
  'settings-security': '/security/settings',
  accessibility: '/accessibility',
  'settings-accessibility': '/accessibility/settings',
  lighthouse: '/seo',
  'settings-lighthouse': '/seo/settings',
  monitoring: '/monitoring',
  'monitoring-moodle': '/monitoring/moodle',
  account: '/account',
  settings: '/settings',
  runner: '/runner',
  domains: '/domains',
  status: '/status',
  deleted: '/deleted-runs',
}
// Sections with a run list; only these have run addresses.
const RUN_VIEWS = new Set(['smoke', 'load', 'security', 'accessibility', 'lighthouse'])
for (const section of RUN_VIEWS) {
  PATHS[comparesOf(section)] = PATHS[section] + '/compare'
  PATHS['reports-' + section] = PATHS[section] + '/reports'
}
// Only these have saved tests.
for (const section of ['smoke', 'load']) PATHS['tests-' + section] = PATHS[section] + '/tests'
const VIEWS = Object.fromEntries(Object.entries(PATHS).map(([view, path]) => [path, view]))

// Suites that are listed in another section (server.py SUITE_GROUPS): their runs open there.
const SECTION_OF = { e2e: 'smoke', custom: 'smoke', scope: 'smoke', basecheck: 'security' }

// Adds the page of an Enterprise plugin (plugins.js); a core address cannot be taken.
export function registerPage(view, path) {
  if (Object.hasOwn(VIEWS, path) || Object.hasOwn(PATHS, view)) throw new Error(`address ${path} already taken`)
  PATHS[view] = path
  VIEWS[path] = view
}

export function sectionOf(suite) {
  return Object.hasOwn(SECTION_OF, suite) ? SECTION_OF[suite] : suite
}

export function hasRuns(view) {
  return RUN_VIEWS.has(view)
}

// Page with the saved comparisons of a section, and back ('' = not such a page).
export function comparesOf(section) {
  return 'compare-' + section
}
export function compareSection(view) {
  const section = view.startsWith('compare-') ? view.slice(8) : ''
  return hasRuns(section) ? section : ''
}

// The section of a page with saved tests or reports ('' = not such a page).
const pageOf = (prefix) => (view) => (view.startsWith(prefix) && Object.hasOwn(PATHS, view) ? view.slice(prefix.length) : '')
export const testsSection = pageOf('tests-')
export const reportsSection = pageOf('reports-')

// id = the open run of a section, or the open comparison of a comparisons page.
export function pathFor(view, id = '') {
  const path = PATHS[view] || '/'
  if (!id) return path
  if (hasRuns(view)) return `${path}/runs/${encodeURIComponent(id)}`
  return compareSection(view) ? `${path}/${encodeURIComponent(id)}` : path
}

export function isPage(pathname) {
  return pathname.replace(/\/+$/, '') === '' || parsePath(pathname).view !== ''
}

// Unknown addresses open the overview.
export function parsePath(pathname) {
  const path = pathname.replace(/\/+$/, '') || '/'
  const m = /^(\/[^/]+)\/runs\/([A-Za-z0-9_-]+)$/.exec(path)
  if (m && hasRuns(VIEWS[m[1]])) return { view: VIEWS[m[1]], run: m[2] }
  const c = /^(\/[^/]+\/compare)\/([A-Za-z0-9-]+)$/.exec(path)
  if (c && compareSection(VIEWS[c[1]] || '')) return { view: VIEWS[c[1]], run: '', compare: c[2] }
  return { view: Object.hasOwn(VIEWS, path) ? VIEWS[path] : '', run: '' }
}
