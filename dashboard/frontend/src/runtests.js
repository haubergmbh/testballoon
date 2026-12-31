import { sectionLabel } from './labels.js'

// The QA section holds the runs of several tests. Runs name them by suite: the standard test runs as 'smoke' (public)
// or 'e2e' (signed in), a saved test as 'custom', the test of entered or reported pages as 'scope',
// which also compares roles or follows links; those say so in their values.
const TESTS = { smoke: 'standard', e2e: 'standard', custom: 'saved', scope: 'companion' }

const ROLES = ['guest', 'student', 'trainer']

export function testOf({ suite, kpis } = {}) {
  if (suite === 'scope' && kpis?.crawl?.as !== undefined) return 'allpages'
  if (suite === 'scope' && kpis?.crawl && !kpis.crawl.given) return 'crawl'
  if (suite === 'scope' && kpis?.roles?.labels?.length > 1) return 'roles'
  return Object.hasOwn(TESTS, suite) ? TESTS[suite] : ''
}

// Name of the test for the run lists; outside QA the name of the section.
export function testLabel(run, t) {
  const { suite } = run
  const test = testOf(run)
  if (test === 'allpages' && run.kpis.crawl.as) {
    const { as } = run.kpis.crawl // a role, or the name of a stored account
    return t('test.allpages') + ': ' + (ROLES.includes(as) && run.kpis.roles?.labels?.[0] !== 'account' ? t('test.role.' + as) : as)
  }
  if (test) return t('test.' + test)
  return suite === 'basecheck' ? t('run.kind.basecheck') : sectionLabel(t, suite || '')
}

// A waiting, running or failed task in the shape of a run. Without details its kind names it.
export function taskRun({ kind, suite, crawl, shots, roles }) {
  return { suite: suite || kind, kpis: { crawl: shots ? { as: roles?.[0] || '' } : crawl, roles: { labels: roles || [] } } }
}
