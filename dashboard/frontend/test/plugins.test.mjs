import test from 'node:test'
import assert from 'node:assert/strict'
import { reasonText } from '../src/monitorstate.js'
import { createRegistry, loadPlugins, withPluginPages } from '../src/plugins.js'
import { parsePath, pathFor } from '../src/routes.js'

const label = { de: 'Seite', en: 'Page' }
const Page = () => null
const entry = (name, pages = []) => ({ name, module: `/plugins/${name}/index.js`, pages })
const run = (entries, mods, opts = {}) => {
  const into = createRegistry()
  return loadPlugins(entries, { React: 'react' }, { into, load: async (url) => mods[url.split('/')[2]], ...opts })
}

test('a plugin adds a page with an address and slots', async () => {
  const r = await run([entry('tb_a', ['/a-page'])], {
    tb_a: {
      register(ui) {
        assert.equal(ui.React, 'react')
        ui.page({ path: '/a-page', label, section: 'smoke', component: Page })
        ui.slot('settings', Page)
        ui.slot('settings', Page, { group: 'reports' })
        ui.slot('settings', Page, { group: 'unknown' })
        ui.dialog({ label, component: Page })
        assert.deepEqual(ui.pages, ['/a-page'])
      },
    },
  })
  assert.deepEqual(r.failed, [])
  assert.deepEqual(r.dialogs, [{ key: 'tb_a-0', label, icon: 'bi-puzzle', component: Page, plugin: 'tb_a' }])
  assert.deepEqual(
    r.slots.settings.map((s) => s.group),
    [undefined, 'reports', undefined],
  )
  assert.equal(pathFor('plugin:/a-page'), '/a-page')
  assert.deepEqual(parsePath('/a-page'), { view: 'plugin:/a-page', run: '' })
  const nav = withPluginPages([{ key: 'smoke' }], [{ key: 'account' }], [...r.pages, { ...r.pages[0], key: 'x', section: '' }], 'de')
  assert.deepEqual(nav.sections[0].children, [{ key: 'plugin:/a-page', label: 'Seite', icon: 'bi-puzzle' }])
  assert.deepEqual(
    nav.accountItems.map((i) => i.key),
    ['account', 'x'],
  )
  const children = ['other', 'compare-smoke', 'settings-smoke'].map((key) => ({ key }))
  assert.deepEqual(
    withPluginPages([{ key: 'smoke', children }], [], r.pages, 'de').sections[0].children.map((c) => c.key),
    ['other', 'plugin:/a-page', 'compare-smoke', 'settings-smoke'],
  )
})

test('a page may name the right it needs in its section', async () => {
  const page = (path, more) => (ui) => ui.page({ path, label, component: Page, ...more })
  const r = await run([entry('tb_n', ['/n1', '/n2', '/n3'])], {
    tb_n: {
      register(ui) {
        page('/n1', { section: 'smoke', need: 'execute' })(ui)
        page('/n2', { section: 'smoke', need: 'everything' })(ui)
        page('/n3', { need: 'execute' })(ui)
      },
    },
  })
  assert.deepEqual(
    r.pages.map((p) => p.need),
    ['execute', undefined, undefined],
  )
  assert.deepEqual(
    withPluginPages([{ key: 'smoke' }], [], r.pages, 'en').sections[0].children.map((c) => c.need),
    ['execute', undefined],
  )
})

test('a failing plugin is skipped as a whole, the others stay', async () => {
  const warn = console.warn
  console.warn = () => {}
  try {
    const mods = {
      tb_bad: {
        register(ui) {
          ui.slot('settings', Page)
          ui.page({ path: '/other', label, component: Page })
        },
      },
      tb_core: {
        register(ui) {
          ui.page({ path: '/security', label, component: Page })
        },
      },
      tb_ok: {
        register(ui) {
          ui.slot('run-detail', Page)
        },
      },
    }
    const s = await run([entry('tb_bad'), entry('tb_core', ['/security']), entry('tb_slow'), entry('tb_ok')], mods, {
      timeout: 50,
      load: (url) => (url.includes('tb_slow') ? new Promise(() => {}) : Promise.resolve(mods[url.split('/')[2]])),
    })
    assert.deepEqual(s.failed, ['tb_bad', 'tb_core', 'tb_slow'])
    assert.equal(s.slots.settings.length, 0)
    assert.equal(s.slots['run-detail'].length, 1)
    assert.equal(parsePath('/security').view, 'security')
  } finally {
    console.warn = warn
  }
})

test('one plugin may bring the browser side of a control', async () => {
  const obj = { Domains: Page, domain: () => '', proof: () => null, credit: () => ({ balance: 5 }), hints: { runs: { en: 'Elsewhere' } } }
  const control = {
    register(ui) {
      ui.control(obj)
    },
  }
  const r = await run([entry('tb_a')], { tb_a: control })
  assert.deepEqual(r.control, obj)
  const warn = console.warn
  console.warn = () => {}
  try {
    const twice = await run([entry('tb_a'), entry('tb_b'), entry('tb_c')], {
      tb_a: control,
      tb_b: control,
      tb_c: {
        register(ui) {
          ui.control({ domain: () => '' })
        },
      },
    })
    assert.deepEqual([twice.control, twice.failed], [obj, ['tb_b', 'tb_c']])
  } finally {
    console.warn = warn
  }
})

test('a page that adds a test stands in the menu of the saved tests, where there is one', () => {
  const page = { key: 'plugin:/qa/record', label, icon: 'bi-x', section: 'smoke', addTest: true }
  const nav = (children) => withPluginPages([{ key: 'smoke', children }], [], [page], 'en').sections[0].children.map((c) => c.key)
  assert.deepEqual(nav([{ key: 'tests-smoke' }, { key: 'compare-smoke' }]), ['tests-smoke', 'compare-smoke'])
  assert.deepEqual(nav([{ key: 'compare-smoke' }]), ['plugin:/qa/record', 'compare-smoke'])
})

test('no plugins (OS)', async () => {
  const r = await run(undefined, {})
  assert.deepEqual([r.pages, r.failed, r.control], [[], [], null])
})

test('a plugin adds a kind of check to the monitoring', async () => {
  const kind = { kind: 'login', label, Fields: Page, minInterval: 300, reasons: { rejected: { de: 'abgelehnt', en: 'rejected' } } }
  const r = await run([entry('tb_a')], {
    tb_a: {
      register(ui) {
        ui.monitorKind(kind)
      },
    },
  })
  const k = r.monitorKinds.login
  assert.deepEqual([k.minInterval, k.errors, k.Fields], [300, {}, Page])
  const t = (key) => ({ 'mon.reason.dns': 'DNS', 'mon.reason.other': 'failed' })[key] || key
  assert.deepEqual(
    ['rejected', 'dns', 'new', ''].map((reason) => reasonText(t, 'en', k, reason)),
    ['rejected', 'DNS', 'failed', ''],
  )
  assert.equal(reasonText(t, 'en', undefined, 'rejected'), 'failed')
  const warn = console.warn
  console.warn = () => {}
  const bad = await run([entry('tb_b')], {
    tb_b: {
      register(ui) {
        ui.monitorKind({ kind: 'x', label })
      },
    },
  })
  console.warn = warn
  assert.deepEqual(bad.failed, ['tb_b'])
})
