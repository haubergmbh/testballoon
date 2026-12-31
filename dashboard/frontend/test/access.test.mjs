import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canIn, canStartSuite, gateAccess, isAdmin } from '../src/access.js'

const NAV = {
  sections: [
    { key: '' },
    { key: 'smoke', children: [{ key: 'plugin:/qa/record' }, { key: 'compare-smoke' }, { key: 'settings-smoke' }] },
    { key: 'load', children: [{ key: 'settings-load' }] },
    { key: 'monitoring' },
  ],
  accountItems: [
    { key: 'account' },
    { key: 'settings' },
    { key: 'domains' },
    { key: 'runner' },
    { key: 'status' },
    { key: 'deleted' },
    { key: 'plugin:/schedules' },
  ],
}

test('admins and an unknown account keep everything', () => {
  assert.deepEqual(gateAccess(NAV, null), NAV)
  assert.deepEqual(gateAccess(NAV, { admin: true, areas: {} }), NAV)
  assert.ok(isAdmin(null) && canIn(null, 'load', 'execute') && canStartSuite(null))
})

test('a user sees the readable areas, without settings and pages of plugins', () => {
  assert.deepEqual(gateAccess(NAV, { admin: false, areas: { smoke: 'read', load: 'execute' } }), {
    sections: [
      { key: '', children: undefined },
      { key: 'smoke', children: [{ key: 'compare-smoke' }] },
      { key: 'load', children: undefined },
    ],
    accountItems: [{ key: 'account' }, { key: 'status' }],
  })
  assert.deepEqual(
    gateAccess(NAV, { admin: false, areas: {} }).sections.map((s) => s.key),
    [''],
  )
})

test('a page of a plugin opens with the right it names in its section', () => {
  const nav = { ...NAV, sections: ['smoke', 'load'].map((key) => ({ key, children: [{ key: 'plugin:/x', need: 'execute' }, { key: 'plugin:/y' }] })) }
  const shown = (areas) => gateAccess(nav, { admin: false, areas }).sections.map((s) => (s.children || []).map((c) => c.key))
  assert.deepEqual(shown({ smoke: 'execute', load: 'read' }), [['plugin:/x'], []])
  assert.deepEqual(
    gateAccess({ sections: [], accountItems: [{ key: 'plugin:/x', need: 'execute' }] }, { admin: false, areas: { smoke: 'execute' } }).accountItems,
    [],
  )
})

test('rights per area, also by suite, kind and view', () => {
  const access = { admin: false, areas: { smoke: 'read', load: 'execute' } }
  assert.ok(canIn(access, 'e2e') && canIn(access, 'qa') && canIn(access, 'compare-smoke') && canIn(access, 'performance', 'execute'))
  assert.ok(!canIn(access, 'smoke', 'execute') && !canIn(access, 'security') && !canIn(access, '') && !canIn(access, 'constructor'))
  assert.ok(!canStartSuite(access))
  assert.ok(canStartSuite({ admin: false, areas: { smoke: 'execute', security: 'execute', accessibility: 'execute', lighthouse: 'execute' } }))
})
