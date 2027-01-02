// Browser side of the plugin contract. /api/config lists the plugins with an own UI; each one is
// an ES module that exports register(ui) and adds pages, dialogs and slots. A plugin that fails is reported and skipped, the
// dashboard itself keeps working.
import { inLanguage } from './texts.js'
import { registerPage } from './routes.js'

// Fixed places of the core and their props. Every place may stay empty.
// section-bar and saved-tests are deprecated since v23: use export-actions, report-actions and start-options.
export const SLOTS = [
  'settings',
  'run-detail',
  'run-head',
  'result-cover',
  'run-row',
  'runs-bar',
  'tool-settings',
  'overview',
  'section-bar',
  'section-head',
  'status',
  'saved-tests',
  'shots-bar',
  'shot-row',
  'shot-detail',
  'finding-actions',
  'run-actions',
  'ai-result',
  'ai-answer',
  'ai-overlay',
  'compare-ai',
  'compare-bar',
  'pairing',
  'pairing-settings',
  'version-update',
  'start-options',
  'export-actions',
  'report-actions',
  'pages-bar',
  'account-menu',
  'banner',
  'footer',
  'account',
  'overview-start',
  'overview-stats',
  'overlay',
]
const SETTING_GROUPS = ['website', 'notices', 'reports', 'access']
const LOAD_TIMEOUT_MS = 8000

export function createRegistry() {
  return { pages: [], dialogs: [], control: null, monitorKinds: {}, slots: Object.fromEntries(SLOTS.map((s) => [s, []])), failed: [] }
}

export const registry = createRegistry()

// Collects what one plugin registers; applied only after register() returned, so a failure leaves nothing behind.
export function pluginApi(entry, host) {
  const own = { pages: [], dialogs: [], slots: [], control: null, monitorKinds: {} }
  const ui = {
    ...host,
    pages: entry.pages || [],
    // need: 'read' or 'execute' in the section opens the page to accounts with that right, else it is for admins.
    // control: only for accounts that signed in through api.control.
    // addTest: no item of its own in the navigation, it stands in the menu "Add test" of the saved tests of its section.
    page({ path, label, icon, section, control, need, addTest, component }) {
      if (!ui.pages.includes(path)) throw new Error(`page ${path} is not announced by the server`)
      if (own.pages.some((p) => p.path === path)) throw new Error(`page ${path} registered twice`)
      if (!label || !label.en || !component) throw new Error(`page ${path} needs label.en and component`)
      own.pages.push({
        key: 'plugin:' + path,
        path,
        label,
        icon: icon || 'bi-puzzle',
        section: section || '',
        control: control === true,
        addTest: addTest === true,
        component,
        plugin: entry.name,
        ...(['read', 'execute'].includes(need) && section ? { need } : {}),
      })
    },
    dialog({ label, icon, component }) {
      if (!label || !label.en || !component) throw new Error('a dialog needs label.en and component')
      own.dialogs.push({ key: `${entry.name}-${own.dialogs.length}`, label, icon: icon || 'bi-puzzle', component, plugin: entry.name })
    },
    // group: where a card of the slot settings stands: website, notices, reports or access (the last one without a group).
    slot(name, component, { group = '' } = {}) {
      if (!SLOTS.includes(name) || !component) throw new Error(`unknown slot ${name}`)
      own.slots.push({ name, component, plugin: entry.name, ...(SETTING_GROUPS.includes(group) ? { group } : {}) })
    },
    // Browser side of api.control, where the domains and accounts of the dashboard are kept elsewhere: the domains page, the target domain
    // ('' = none), its proof { has_domain, verified } and, if load tests cost minutes there, credit { balance, topup }.
    // hints: other introductions as { language: text } for the entered pages (pages) and the runner (runs).
    control({ Domains, domain, proof, credit, hints }) {
      if (own.control || !Domains || !domain || !proof) throw new Error('bad or second control')
      own.control = { Domains, domain, proof, credit: credit || (() => null), hints: hints || {} }
    },
    // Browser side of api.monitor_kind, texts as { language: text }, en required: label and hint of the choice in the form, resting = why the check
    // rests, reasons and errors by code, contains and slow = other texts for these two fields, minInterval in seconds.
    // Fields (inside the form) and Below (after it, for forms of its own) get { config, setConfig, domain, path, setPath, extra, setExtra }.
    monitorKind({ kind, label, Fields, ...more }) {
      if (!kind || own.monitorKinds[kind] || !label || !label.en || !Fields) throw new Error('bad monitor kind')
      own.monitorKinds[kind] = { minInterval: 0, reasons: {}, errors: {}, ...more, label, Fields }
    },
  }
  return { ui, own }
}

function withTimeout(promise, ms) {
  let timer
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

export async function loadPlugins(entries, host, { into = registry, load = (url) => import(/* @vite-ignore */ url), timeout = LOAD_TIMEOUT_MS } = {}) {
  const list = Array.isArray(entries) ? entries : []
  const results = await Promise.allSettled(
    list.map(async (entry) => {
      const mod = await withTimeout(load(entry.module), timeout)
      const { ui, own } = pluginApi(entry, host)
      mod.register(ui)
      return own
    }),
  )
  results.forEach((r, i) => {
    try {
      if (r.status === 'rejected') throw r.reason
      if (r.value.control && into.control) throw new Error('second control')
      into.control = r.value.control || into.control
      Object.assign(into.monitorKinds, r.value.monitorKinds)
      r.value.pages.forEach((p) => registerPage(p.key, p.path))
      into.pages.push(...r.value.pages)
      into.dialogs.push(...r.value.dialogs)
      r.value.slots.forEach((s) => into.slots[s.name].push(s))
    } catch (e) {
      into.failed.push(list[i].name)
      console.warn(`plugin ${list[i].name} not loaded:`, e)
    }
  })
  return into
}

// Plugin pages as navigation items: below their section, before comparisons and settings, or in the account menu when the section is unknown.
export function withPluginPages(sections, accountItems, pages, lang) {
  const item = (p) => ({ key: p.key, label: inLanguage(p.label, lang), icon: p.icon, ...(p.need ? { need: p.need } : {}) })
  const testsOf = (s) => (s.children || []).some((c) => c.key === 'tests-' + s.key)
  const known = new Set(sections.map((s) => s.key))
  return {
    sections: sections.map((s) => {
      const extra = pages.filter((p) => p.section && p.section === s.key && !(p.addTest && testsOf(s))).map(item)
      if (!extra.length) return s
      const own = s.children || []
      const at = own.findIndex((c) => /^(compare|reports|settings)-/.test(c.key))
      return { ...s, children: at < 0 ? [...own, ...extra] : [...own.slice(0, at), ...extra, ...own.slice(at)] }
    }),
    accountItems: [...accountItems, ...pages.filter((p) => !p.section || !known.has(p.section)).map(item)],
  }
}
