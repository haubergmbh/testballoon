import test from 'node:test'
import assert from 'node:assert/strict'
import { TOOL_SETTINGS } from '../src/features.js'
import { comparesOf, compareSection, hasRuns, isPage, parsePath, pathFor, sectionOf, reportsSection, testsSection } from '../src/routes.js'

test('every section has its own address and finds back', () => {
  const views = [
    '',
    'smoke',
    'load',
    'security',
    'accessibility',
    'lighthouse',
    'monitoring',
    'monitoring-moodle',
    'account',
    'settings',
    'runner',
    'domains',
    'status',
    ...Object.keys(TOOL_SETTINGS),
  ]
  assert.equal(new Set(views.map((v) => pathFor(v))).size, views.length)
  for (const view of views) assert.deepEqual(parsePath(pathFor(view)), { view, run: '' })
  assert.equal(pathFor('smoke'), '/qa')
  assert.equal(pathFor('load'), '/loadtest')
  assert.equal(pathFor('settings-lighthouse'), '/seo/settings')
  assert.equal(pathFor('settings-security'), '/security/settings')
  assert.deepEqual(parsePath('/security/'), { view: 'security', run: '' })
})

test('run addresses exist for sections with runs only', () => {
  assert.equal(pathFor('security', 'a-1'), '/security/runs/a-1')
  assert.deepEqual(parsePath('/security/runs/a-1'), { view: 'security', run: 'a-1' })
  assert.equal(pathFor('settings', 'a-1'), '/settings')
  assert.equal(hasRuns(''), false)
  assert.deepEqual(parsePath('/settings/runs/a-1'), { view: '', run: '' })
})

test('comparisons have a page per section and an address each', () => {
  assert.equal(pathFor(comparesOf('smoke')), '/qa/compare')
  assert.deepEqual(parsePath('/qa/compare/'), { view: 'compare-smoke', run: '' })
  assert.equal(pathFor('compare-security', 'c-1'), '/security/compare/c-1')
  assert.deepEqual(parsePath('/security/compare/c-1'), { view: 'compare-security', run: '', compare: 'c-1' })
  assert.equal(compareSection('compare-security'), 'security')
  for (const view of ['', 'security', 'compare-settings', 'compare-constructor']) assert.equal(compareSection(view), '')
  assert.deepEqual(parsePath('/settings/compare/c-1'), { view: '', run: '' })
})

test('saved tests and reports have an address per section', () => {
  assert.equal(pathFor('tests-smoke'), '/qa/tests')
  assert.deepEqual(parsePath('/loadtest/tests'), { view: 'tests-load', run: '' })
  assert.deepEqual(parsePath('/security/tests'), { view: '', run: '' }, 'only sections with saved tests')
  assert.equal(pathFor('reports-security'), '/security/reports')
  assert.deepEqual(parsePath('/seo/reports'), { view: 'reports-lighthouse', run: '' })
  assert.deepEqual(
    [testsSection('tests-smoke'), reportsSection('reports-load'), testsSection('reports-load'), reportsSection('smoke')],
    ['smoke', 'load', '', ''],
  )
})

test('runs open in the section that lists them', () => {
  assert.deepEqual(['smoke', 'e2e', 'custom', 'scope'].map(sectionOf), ['smoke', 'smoke', 'smoke', 'smoke'])
  assert.equal(sectionOf('basecheck'), 'security')
  assert.equal(sectionOf('lighthouse'), 'lighthouse')
  assert.equal(sectionOf('constructor'), 'constructor')
  assert.equal(parsePath('/scope').view, '') // the area scan page is gone, without a redirect
})

test('unknown addresses open the overview', () => {
  for (const p of ['/nope', '/dash/', '/constructor', '/security/runs/', '/security/runs/a%20b', '//x']) {
    assert.deepEqual(parsePath(p).run, '', p)
  }
  assert.equal(parsePath('/nope').view, '')
  assert.equal(parsePath('/constructor').view, '')
})

test('an address that names no page is told apart from the overview', () => {
  for (const path of ['/', '', '/qa', '/qa/runs/a-1', '/security/compare/c-1']) assert.equal(isPage(path), true, path)
  for (const path of ['/nope', '/qa/nope', '/settings/runs/a-1']) assert.equal(isPage(path), false, path)
})
