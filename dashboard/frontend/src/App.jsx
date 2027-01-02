import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { againKind, againStart, againTarget } from './again.js'
import { targetHost } from './errors.js'
import { api, setUnauthorizedHandler } from './api.js'
import { checkDelay, createRenewer, expiredUrl } from './session.js'
import { toCsv, downloadCsv, runFindingsCsv } from './csv.js'
import { fmtDateTime } from './time.js'
import TopNav, { AreaHead, SubNav, pageName } from './components/Nav.jsx'
import SiteMenu from './components/SiteMenu.jsx'
import Reports from './components/Reports.jsx'
import { ActionMenu } from './components/tablekit.jsx'
import { siteOf } from './site.js'
import { siteList } from './sites.js'
import { areaOf } from './areas.js'
import { printWhenReady } from './printpage.js'
import { watchDialogs } from './dialogfocus.js'
import { comparesOf, compareSection, hasRuns, isPage, parsePath, pathFor, reportsSection, sectionOf, testsSection } from './routes.js'
import TraceModal from './components/TraceModal.jsx'
import Overview from './components/Overview.jsx'
import AccountPanel from './components/AccountPanel.jsx'
import Settings from './components/Settings.jsx'
import SettingsSearch from './components/SettingsSearch.jsx'
import ToolSettings from './components/ToolSettings.jsx'
import RunnerPanel from './components/RunnerPanel.jsx'
import DeletedRuns from './components/DeletedRuns.jsx'
import DomainsPanel from './components/DomainsPanel.jsx'
import EndedRun from './components/EndedRun.jsx'
import RunLog from './components/RunLog.jsx'
import MonitorPanel from './components/MonitorPanel.jsx'
import MoodlePanel from './components/MoodlePanel.jsx'
import Pages from './components/Pages.jsx'
import Pairing from './components/Pairing.jsx'
import NoDomain from './components/NoDomain.jsx'
import { ProofNote } from './components/Proof.jsx'
import { ProofContext, missingProof } from './proof.js'
import Notices from './components/Notices.jsx'
import StatusPanel from './components/StatusPanel.jsx'
import SavedTests from './components/SavedTests.jsx'
import IgnoreDialog from './components/IgnoreDialog.jsx'
import CompareList from './components/CompareList.jsx'
import ComparePick from './components/ComparePick.jsx'
import CompareView from './components/CompareView.jsx'
import { requestErrText } from './runerror.js'
import { useRunTrigger } from './components/RunTrigger.jsx'
import ProductView from './viewspec/ProductView.jsx'
import { FINDING_SUITES } from './viewspec/capabilities.js'
import { useLang } from './i18n.js'
import { inLanguage } from './texts.js'
import useReturns from './usereturns.js'
import { PROJECT_URL, accessLink } from './links.js'
import { canStartRun, editionKey, gateToolSettings, TOOL_SETTINGS, gateAccountItems, gateRunner } from './features.js'
import { canIn, canStartSuite, gateAccess, isAdmin } from './access.js'
import { registry, withPluginPages } from './plugins.js'
import EngineCard from './components/EngineCard.jsx'
import { PluginDialog, PluginNotice, PluginPage, PluginSlot } from './components/PluginView.jsx'

// The sections of the sidebar; the key is the `suite` of their runs. Plugins add pages of their own (plugins.js).
const subPages = (s) => [{ key: comparesOf(s) }, { key: 'reports-' + s }, { key: 'settings-' + s }]
const SECTIONS = [
  { key: '' },
  { key: 'smoke', children: [{ key: 'tests-smoke' }, ...subPages('smoke')] },
  { key: 'load', children: [{ key: 'tests-load' }, ...subPages('load')] },
  { key: 'security', children: subPages('security') },
  { key: 'accessibility', children: subPages('accessibility') },
  { key: 'lighthouse', children: subPages('lighthouse') },
  { key: 'monitoring' },
]
// Account/global items = the top-right burger menu (both viewports).
const ACCOUNT_ITEMS = [{ key: 'account' }, { key: 'settings' }, { key: 'domains' }, { key: 'runner' }, { key: 'status' }, { key: 'deleted' }]
// The tabs of the monitoring, each with its own address.
const MONITOR_TABS = [
  ['monitoring', 'mon.tab.site'],
  ['monitoring-moodle', 'mon.tab.moodle'],
]

// What the start button of a section starts.
const START_KINDS = { smoke: 'qa', load: 'performance', security: 'security', accessibility: 'accessibility', lighthouse: 'lighthouse' }

// The address, plus what the history entry knows about a comparison that is not saved yet.
function readRoute() {
  const route = parsePath(window.location.pathname)
  // Without runs in the history entry, compare/new is the choice of runs.
  const runs = window.history.state?.compareRuns
  // print: a report was asked for, report: the whole section on the page of the reports.
  const { print = false, report = '' } = window.history.state || {}
  // site: the website whose pages are open on the page "Domains".
  const site = route.view === 'domains' && /^#[a-z0-9.-]+$/i.test(window.location.hash) ? window.location.hash.slice(1) : ''
  // lost: the address names no page here, the overview says so.
  return { ...route, site, lost: !isPage(window.location.pathname), print, report, ...(route.compare === 'new' && runs ? { compareRuns: runs } : {}) }
}

export default function App() {
  const { t, lang } = useLang()
  // The address is the state: section + open run (routes.js).
  const [route, setRoute] = useState(readRoute)
  const suite = route.view
  const navigate = useCallback((view, id = '', replace = false, state = null) => {
    const path = pathFor(view, id)
    if (path !== window.location.pathname || state || window.history.state) window.history[replace ? 'replaceState' : 'pushState'](state, '', path)
    setRoute(readRoute())
  }, [])
  const [settingsCard, setSettingsCard] = useState('') // which card of the settings is open at once
  const openSettings = (card) => {
    setSettingsCard(card)
    navigate('settings')
  }
  useEffect(() => {
    if (route.view !== 'settings') setSettingsCard('')
  }, [route.view])
  const openView = useCallback((view) => navigate(view), [navigate])
  // The website whose pages are open on the page "Domains" stands behind the # of the address, so back and reload keep working.
  const openPages = useCallback((domain = '') => {
    window.history.pushState(null, '', pathFor('domains') + (domain ? '#' + domain : ''))
    setRoute(readRoute())
  }, [])
  const listOf = route.view === 'domains' ? route.site : ''
  useEffect(() => {
    const sync = () => setRoute(readRoute())
    // Clean up the first address once: unknown path → overview, one-time parameters gone.
    window.history.replaceState(window.history.state, '', pathFor(route.view, route.run || route.compare) + (route.site ? '#' + route.site : ''))
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- first address only
  const [specsReload, setSpecsReload] = useState(0) // bump → SavedTests re-fetches (e.g. after a recording is saved)
  const [savingTest, setSavingTest] = useState(null) // { name, target } while a plugin saves a test
  const [includeHidden, setIncludeHidden] = useState(false)
  const [sitesOf, setSitesOf] = useState({ area: null, rows: [] }) // websites with runs, of the section they were read for
  const [chosenSite, setSite] = useState(null) // the website the pages show, '' = all, null = not decided yet
  const site = chosenSite || ''
  const [sqaTargets, setSqaTargets] = useState([]) // configured target registry (switcher source)
  // the target of the shown website ('' = primary) → runs/config
  const activeTargetUuid = (site && sqaTargets.find((tg) => siteOf(tg.domain) === site)?.uuid) || ''
  const [runs, setRuns] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [selected, setSelected] = useState(null)
  const [runMissing, setRunMissing] = useState(false) // the address names a run that does not exist (any more)
  const [endedRun, setEndedRun] = useState(null) // the log of the run in the address, when it ended without a result
  const main = useRef(null) // the content next to the navigation
  const clickedRun = useRef(null) // row behind the last click, saves the lookup by uuid
  const [findings, setFindings] = useState([])
  const [findingsRev, setFindingsRev] = useState(0) // counts up when findings were hidden or restored
  const [ignoring, setIgnoring] = useState(null) // {rows, title} while the dialog 'hide permanently' is open
  const [traces, setTraces] = useState([]) // Playwright traces for the open run
  const [traceModal, setTraceModal] = useState(null) // { href, label } for the in-page trace viewer
  const [compareSel, setCompareSel] = useState([])
  const [credit, setCredit] = useState(null) // load test minutes, where a control keeps them: { balance, topup }
  const [news, setNews] = useState([]) // messages of the news feed
  const [expired, setExpired] = useState(false) // session over → render nothing while the browser leaves
  const [session, setSession] = useState(null) // {left: seconds until the session ends}
  const [targetDomain, setTargetDomain] = useState('') // target domain of /api/config, used until the live one is known
  const [liveDomain, setLiveDomain] = useState(null) // target domain read from the control; null = unknown
  const [ownership, setOwnership] = useState(null) // {has_domain, verified} | null — target-domain ownership gate
  const [viewOnly, setViewOnly] = useState(false) // the session may only read
  const [managed, setManaged] = useState(false) // a control keeps the domains and accounts (db/dashplugins.py)
  const [controlOn, setControlOn] = useState(null) // signed in through it; null = loading
  const [passwordUrl, setPasswordUrl] = useState('') // local admin only: change-password page
  const [localInfo, setLocalInfo] = useState(undefined) // admin + installation; null = managed
  const [access, setAccess] = useState(null) // rights of the account; null = loading
  const [edition, setEdition] = useState('') // text key of the edition, shown in the footer and the account
  const [features, setFeatures] = useState(null) // Enterprise plugin features; null = loading
  const [aiNode, setAiNode] = useState(null) // place of the menu "AI tools", which the result fills (AiEvaluate.jsx)
  const [aiReady, setAiReady] = useState(false) // the user's AI provider is set up
  const [targetDomains, setTargetDomains] = useState(null) // own proven domains for plugin pages
  const [runnerOn, setRunnerOn] = useState(false) // the runner page is on
  // The run buttons of the sections start on the local runner.
  const localRuns = runnerOn && Boolean(localInfo)
  const [dialog, setDialog] = useState('') // open plugin dialog
  const closeDialog = useCallback(() => setDialog(''), [])
  const coreSections = useMemo(() => gateToolSettings(SECTIONS, { controlOn, localRuns }), [controlOn, localRuns])
  const coreAccountItems = useMemo(
    () => gateRunner(gateAccountItems(ACCOUNT_ITEMS, controlOn, localRuns), runnerOn, !localInfo, registry.control ? controlOn : false),
    [controlOn, runnerOn, localInfo, localRuns],
  )
  const { sections, accountItems } = useMemo(
    () =>
      gateAccess(
        withPluginPages(
          coreSections,
          coreAccountItems,
          registry.pages.filter((p) => !p.control || controlOn !== false),
          lang,
        ),
        access,
      ),
    [coreSections, coreAccountItems, controlOn, lang, access],
  )
  const admin = isAdmin(access)
  const pluginView = suite.startsWith('plugin:')
  const page = pluginView ? registry.pages.find((p) => p.key === suite) : null
  const section = page ? page.section : suite
  const area = testsSection(suite) || reportsSection(suite) || suite // the section whose runs the page shows
  const canAct = canIn(access, section, 'execute') // start, hide and note in the open section
  const readOnly = viewOnly || !canAct
  const tool = areaOf(section) // the section a sub-page belongs to; its tests start from the head of every page
  // Pages without an item of their own: the tabs of the monitoring, and what adds a test.
  const addsTest = (p) =>
    p.addTest && p.section && (isAdmin(access) || Boolean(p.need && canIn(access, p.section, p.need))) && !(p.control && controlOn === false)
  const navView = MONITOR_TABS.some(([view]) => view === suite) ? 'monitoring' : page && addsTest(page) ? 'tests-' + page.section : suite
  // Views that need the target domain: QA, the load test and the pages below them.
  const needsTarget = ['smoke', 'load'].includes(tool)

  // The websites of the section. Read again per page: a domain proven on the domains page can be chosen at once.
  const sitesArea = hasRuns(area) ? area : ''
  const loadSites = useCallback(
    () =>
      api
        .sites(sitesArea)
        .then((rows) => setSitesOf({ area: sitesArea, rows: Array.isArray(rows) ? rows : [] }))
        .catch(() => setSitesOf({ area: sitesArea, rows: [] })),
    [sitesArea],
  )
  useEffect(() => {
    loadSites()
  }, [loadSites, suite])
  const sites = useMemo(() => siteList(sitesOf.area === sitesArea ? sitesOf.rows : [], sqaTargets, site), [sitesOf, sitesArea, sqaTargets, site])

  useEffect(() => {
    api
      .news()
      .then((r) => setNews(Array.isArray(r && r.items) ? r.items : []))
      .catch(() => {})
  }, [])

  // Managed: the domains of this dashboard, offered wherever a run, a recording or a setting needs one. Read
  // again after a change on the domains page.
  const loadSqaTargets = useCallback(() => {
    if (controlOn !== true) return
    api
      .sqaTargets()
      .then((r) => setSqaTargets(Array.isArray(r && r.targets) ? r.targets : []))
      .catch(() => setSqaTargets([]))
  }, [controlOn])
  useEffect(() => {
    loadSqaTargets()
  }, [loadSqaTargets])

  // What is left for load tests, as far as the control knows.
  useEffect(() => {
    if (controlOn !== true) return
    Promise.resolve(registry.control ? registry.control.credit() : null)
      .then(setCredit)
      .catch(() => {})
  }, [controlOn])

  // Dashboard config.
  useEffect(() => {
    api
      .config()
      .then((c) => {
        setSession({ left: (c && c.session_expires_in) || 0 })
        setTargetDomain((c && c.target_domain) || '')
        setViewOnly(!!(c && c.read_only))
        setManaged(!!(c && c.managed))
        setControlOn(!!(c && c.control))
        setPasswordUrl((c && c.password_url) || '')
        setLocalInfo(c && !c.managed ? { email: c.account_email, edition: editionKey(c), version: c.version, passwordUrl: c.password_url } : null)
        setAccess((c && c.access) || null)
        setFeatures(Array.isArray(c && c.features) ? c.features : [])
        setEdition(editionKey(c))
        setRunnerOn(!!(c && c.runner === true))
        setAiReady(!!(c && c.ai === true))
      })
      .catch(() => {
        setLocalInfo(null)
      })
  }, [])

  // The target domain read live from the control. When the read fails, the one in /api/config stays in use.
  useEffect(() => {
    if (controlOn !== true) return undefined
    if (!needsTarget) return undefined
    let alive = true
    Promise.resolve(registry.control ? registry.control.domain() : null)
      .then((domain) => {
        if (alive && domain != null) setLiveDomain(domain)
      })
      .catch(() => {
        /* unauthorised or transient → keep the one of /api/config */
      })
    return () => {
      alive = false
    }
  }, [suite, needsTarget, controlOn])

  // Runs need a domain that is proven to belong to the user; the server checks it again. Read on every change of view, so
  // the start buttons work as soon as it is proven. null = unknown, does not block.
  useEffect(() => {
    if (controlOn !== true) return undefined
    let alive = true
    Promise.resolve(registry.control ? registry.control.proof() : null)
      .then((r) => {
        if (alive) setOwnership(r ? { has_domain: !!r.has_domain, verified: !!r.verified } : null)
      })
      .catch(() => {
        /* unauthorised / transient → leave as-is (do not block) */
      })
    return () => {
      alive = false
    }
  }, [suite, controlOn])

  // Session expired: any 401 hides the page at once and signs the user out. The login page says
  // why and leads back here.
  const langRef = useRef(lang)
  langRef.current = lang
  useEffect(() => {
    let leaving = false
    setUnauthorizedHandler(() => {
      if (leaving) return
      leaving = true
      setExpired(true)
      window.location.replace(expiredUrl(window.location.pathname, langRef.current))
    })
    return () => setUnauthorizedHandler(null)
  }, [])

  // Ask the server when the session should be over: another tab may have renewed it, else the 401 signs out.
  useEffect(() => {
    if (!session || !session.left) return undefined
    const timer = setTimeout(() => {
      api
        .config()
        .then((c) => setSession({ left: (c && c.session_expires_in) || 0 }))
        .catch(() => {})
    }, checkDelay(session.left))
    return () => clearTimeout(timer)
  }, [session])

  // Working in the dashboard keeps a local session alive; background polling alone does not.
  useEffect(() => {
    if (!passwordUrl) return undefined // only local accounts have one; the others end as the control set them
    const renew = createRenewer(() =>
      api
        .renewSession()
        .then((r) => setSession({ left: (r && r.session_expires_in) || 0 }))
        .catch(() => {}),
    )
    const events = ['pointerdown', 'keydown']
    events.forEach((name) => window.addEventListener(name, renew))
    return () => events.forEach((name) => window.removeEventListener(name, renew))
  }, [passwordUrl])

  // A page restored by the browser's "Back" would show old data: load it again.
  useEffect(() => {
    const onShow = (e) => {
      if (e.persisted) window.location.reload()
    }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])

  // Starts tests and shows when they are queued and done (RunTrigger.jsx).
  const canTrigger = managed && controlOn === true
  const controlHint = (place) => (!localRuns && registry.control && inLanguage(registry.control.hints[place], lang)) || ''
  const [proofFor, setProofFor] = useState('') // domain whose run was refused → its proof opens on the domains page
  useEffect(() => {
    if (suite !== 'domains') setProofFor('')
  }, [suite])
  const onNeedProof = useCallback(
    (domain) => {
      setProofFor(domain)
      navigate('domains')
    },
    [navigate],
  )

  // An address may name a page this mode or edition does not offer → fall back to the overview.
  useEffect(() => {
    if (features === null) return
    const offered = [...sections.flatMap((s) => [s, ...(s.children || [])]), ...accountItems]
    if (offered.some((i) => i.key === navView)) return
    navigate('', '', true)
    setRoute((r) => ({ ...r, lost: true }))
  }, [features, sections, accountItems, navView, navigate])

  // With an own runner the dashboard keeps the proven domains: offer exactly those to the plugin pages. The server checks them.
  useEffect(() => {
    if (!localRuns || !pluginView || !needsTarget) return undefined
    let alive = true
    api
      .targetList()
      .then((r) => {
        if (alive) setTargetDomains((r.targets || []).filter((t) => t.verified_at).map((t) => t.domain))
      })
      .catch(() => {
        if (alive) setTargetDomains([])
      })
    return () => {
      alive = false
    }
  }, [localRuns, suite, pluginView, needsTarget])

  // The proven domains for the quick start and the start buttons, read again on every change of view and on return to the tab. undefined = loading, null = not known.
  const [proven, setProven] = useState(undefined)
  const [unproven, setUnproven] = useState([]) // the other domains of the list
  const returns = useReturns()
  useEffect(() => {
    if (!localRuns) return undefined
    let alive = true
    api
      .targetList()
      .then((r) => {
        if (!alive) return
        const targets = r.targets || []
        setProven(targets.filter((d) => d.verified_at).map((d) => d.domain))
        setUnproven(targets.filter((d) => !d.verified_at).map((d) => d.domain))
      })
      .catch(() => alive && setProven((old) => old || null))
    return () => {
      alive = false
    }
  }, [localRuns, suite, returns])

  // The live value counts, also an empty one after the domain was removed.
  const effectiveTargetDomain = liveDomain != null ? liveDomain : targetDomain
  // Block + explain runs when a target domain IS configured but its ownership is NOT verified. Unknown
  // (null) or no-domain → don't block (the server still fail-closes; other UI prompts to set a domain).
  // With several domains the state of the first says too little: the start names the missing proof.
  const severalDomains = sqaTargets.length > 1
  const targetUnverified = Boolean(ownership && ownership.has_domain && !ownership.verified && !severalDomains)

  const ownVerified = Boolean(ownership && ownership.has_domain && ownership.verified)
  const controlDomains = !ownership || (ownVerified ? !effectiveTargetDomain : severalDomains) ? null : ownVerified ? [effectiveTargetDomain] : []
  const provenDomains = localRuns ? proven : controlDomains

  const lastFetch = useRef(0) // a slow answer for another section or website must not win
  const fetchRuns = useCallback(() => {
    if (chosenSite === null) return Promise.resolve()
    const id = ++lastFetch.current
    const current = (fn) => (x) => {
      if (id === lastFetch.current) fn(x)
    }
    setLoading(true)
    setError(null)
    return api
      .runs({ suite: area, include_hidden: includeHidden ? 1 : '', limit: 200, target: chosenSite })
      .then(current((rows) => setRuns(Array.isArray(rows) ? rows : [])))
      .catch(current((e) => setError(String(e.message))))
      .finally(current(() => setLoading(false)))
  }, [area, includeHidden, chosenSite])
  const runsChanged = useCallback(() => {
    loadSites()
    return fetchRuns()
  }, [loadSites, fetchRuns])

  // A run of another website would start or open unseen: show that website instead. All stays all.
  const showSite = useCallback((other) => setSite((now) => (now === '' || !other ? now : other)), [])
  // A new run never stands on the page of an earlier one: that page closes, and the start page of the section shows the new run.
  const runStarted = useCallback(
    (other, kind) => {
      showSite(other)
      if (readRoute().run) navigate(areaOf(kind))
    },
    [showSite, navigate],
  )
  // The result of a test started again opens at its own address, unless the user went somewhere else.
  const runEnded = useCallback(
    (uuid, kind) => {
      const now = readRoute()
      if (now.view !== areaOf(kind) || now.run) return false
      runsChanged()
      navigate(now.view, uuid)
      return true
    },
    [runsChanged, navigate],
  )
  // "View result" of an ended run; one without a result stands in the list of its section.
  const viewResult = useCallback(
    (uuid, kind) => {
      runsChanged()
      const open = (run) => navigate(sectionOf(run ? run.suite : areaOf(kind)), run ? run.run_uuid : '')
      api
        .compare([uuid])
        .then((c) => open(c.runs[0]))
        .catch(() => open(null))
    },
    [runsChanged, navigate],
  )

  const [pickTemplate, setPickTemplate] = useState(false) // the saved tests open with their templates
  const addTest = useCallback(() => {
    setPickTemplate(true)
    navigate('tests-smoke')
  }, [navigate])
  const {
    startRun,
    showHint,
    showError,
    ui: runTriggerUi,
  } = useRunTrigger({
    onViewResult: viewResult,
    targetUuid: activeTargetUuid,
    local: localRuns,
    credit,
    onNeedProof,
    onOpenView: openView,
    onAddTest: admin && !readOnly ? addTest : null,
    onAddPages: admin && !readOnly ? openPages : null,
    onStarted: runStarted,
    onEnded: runEnded,
    view: site,
    targets: sqaTargets,
  })

  const activeTarget = activeTargetUuid && sqaTargets.find((tg) => tg.uuid === activeTargetUuid)
  const loadTarget = activeTarget ? activeTarget.domain : effectiveTargetDomain
  const onRunSpec = useCallback(
    (s) => startRun('qa', { spec: s.uuid, target: s.address || s.target || effectiveTargetDomain }),
    [startRun, effectiveTargetDomain],
  )

  // Start an earlier test again: a load test is asked for the values it was started with.
  const onAgain = useCallback(
    (run) => {
      const open = (values) => {
        const a = againStart(run, values)
        startRun(a.kind, { ...a.opts, follow: true })
      }
      if (againKind(run) !== 'performance') {
        const { kind, opts } = againStart(run)
        const targetUuid = againTarget(sqaTargets, opts.target)
        // A website that is not in the dashboard any more is replaced by the one in view, and the dialog says so.
        const gone = !localRuns && !targetUuid && targetHost(opts.target) !== targetHost(loadTarget)
        startRun(kind, {
          ...opts,
          follow: true,
          targetUuid,
          ...(gone ? { target: loadTarget, ...(opts.pick ? { pick: { ...opts.pick, sure: false } } : {}) } : {}),
        })
      } else
        api
          .loadLive(run.run_uuid, 999999)
          .then(open)
          .catch(() => showError(t('again.fail')))
    },
    [startRun, showError, t, sqaTargets, loadTarget, localRuns],
  )

  // The runs of the page before must not stand under the name of another section or website.
  useEffect(() => {
    setRuns([])
    setLoading(true)
  }, [area, chosenSite])
  useEffect(() => {
    fetchRuns()
  }, [fetchRuns])

  // The choice for a comparison survives the way to the comparison and back; it belongs to its section.
  const compareOf = compareSection(suite) || area
  useEffect(() => {
    setCompareSel([])
  }, [compareOf])

  const reloadFindings = useCallback(() => {
    if (selected && FINDING_SUITES.has(selected.suite) && selected.run_uuid) {
      api
        .findings(selected.run_uuid, includeHidden)
        .then((f) => setFindings(Array.isArray(f) ? f : []))
        .catch(() => setFindings([]))
    }
  }, [selected, includeHidden])

  // Keep the open run's findings in sync with the Show-hidden toggle.
  useEffect(() => {
    reloadFindings()
  }, [includeHidden]) // eslint-disable-line react-hooks/exhaustive-deps

  // A new comparison keeps its runs in the history entry, a saved one is found by its address.
  const compareSource = useMemo(
    () => (route.compareRuns ? { runs: route.compareRuns } : route.compare && route.compare !== 'new' ? { uuid: route.compare } : null),
    [route.compare, route.compareRuns],
  )

  // At first the website of the run in the address, else the one with the latest run, else the only one there is.
  useEffect(() => {
    if (chosenSite !== null || (route.run && !selected && !endedRun && !runMissing) || (!selected && !endedRun && sitesOf.area !== sitesArea)) return
    const open = selected || endedRun
    setSite(open ? siteOf(open.target) : sites.find((s) => s.last)?.site || (sites.length === 1 ? sites[0].site : ''))
  }, [chosenSite, route.run, selected, endedRun, runMissing, sitesOf, sitesArea, sites])

  // The address decides which run is open: click, back button, bookmark and shared link all end up here.
  useEffect(() => {
    setRunMissing(false)
    setEndedRun(null)
    if (!route.run) {
      loadRun(null)
      return undefined
    }
    const known = [clickedRun.current, ...runs].find((r) => r && r.run_uuid === route.run)
    if (known) {
      loadRun(known)
      return undefined
    }
    let alive = true
    loadRun(null)
    // Without a result there is at least the log of its job; one that still waits or runs stands in the list.
    const withoutResult = () =>
      api
        .runSteps(route.run, 0)
        .then((log) => {
          if (!alive) return
          const section = areaOf(log.kind)
          if (!log.finished) navigate(section, '', true)
          else if (section !== suite) navigate(section, route.run, true)
          else {
            setEndedRun({ ...log, run_uuid: route.run })
            setSite((now) => (now ? siteOf(log.target) : now))
          }
        })
        .catch(() => alive && setRunMissing(true))
    api
      .compare([route.run])
      .then((c) => {
        if (!alive) return
        const run = c && Array.isArray(c.runs) ? c.runs[0] : null
        if (!run || !run.run_uuid) withoutResult()
        else if (sectionOf(run.suite) !== suite && hasRuns(sectionOf(run.suite))) navigate(sectionOf(run.suite), run.run_uuid, true)
        else loadRun(run)
      })
      .catch(() => alive && withoutResult())
    return () => {
      alive = false
    }
  }, [route]) // eslint-disable-line react-hooks/exhaustive-deps -- runs is only a shortcut for the lookup

  function onSelect(run) {
    const view = hasRuns(area) ? area : sectionOf(run.suite)
    clickedRun.current = run.taskOnly ? null : run
    if (run.run_uuid && hasRuns(view)) navigate(view, run.run_uuid)
    else loadRun(run)
  }
  function closeRun() {
    if (route.run) navigate(suite, '', true)
    else loadRun(null)
  }
  // Another website closes the open run: it is not one of its runs.
  function changeSite(next) {
    closeRun()
    setSite(next)
  }
  function changeIncludeHidden(on) {
    closeRun()
    setIncludeHidden(on)
  }

  // An opened page starts at its top; on the way back the browser keeps its place.
  useEffect(() => {
    if (route.run) window.scrollTo(0, 0)
  }, [route.run])
  // A report was asked for: print the page once it is complete, and only once.
  const printing = Boolean(route.print) && (!route.run || Boolean(selected))
  useEffect(() => {
    if (!printing) return undefined
    window.history.replaceState({ ...window.history.state, print: false }, '')
    return printWhenReady()
  }, [printing])

  function loadRun(run) {
    setSelected(run)
    if (run) setSite((now) => (now && run.target ? siteOf(run.target) : now))
    setFindings([])
    setTraces([])
    if (run && FINDING_SUITES.has(run.suite) && run.run_uuid) {
      api
        .findings(run.run_uuid, includeHidden)
        .then((f) => setFindings(Array.isArray(f) ? f : []))
        .catch(() => setFindings([]))
    }
    if (run && run.run_uuid) {
      api
        .traces(run.run_uuid)
        .then((t) => setTraces(Array.isArray(t) ? t : []))
        .catch(() => setTraces([]))
    }
  }

  // Per-run export: the run's findings as CSV (falls back to a summary row for QA/perf runs).
  function onExportRun(run) {
    const name = `sqa-run-${run.run_uuid || run.id}.csv`
    api
      .findings(run.run_uuid, includeHidden)
      .then((f) => downloadCsv(name, runFindingsCsv(run, Array.isArray(f) ? f : [])))
      .catch(() => downloadCsv(name, runFindingsCsv(run, [])))
  }

  function afterRunMutation(run) {
    if (selected && selected.id === run.id) closeRun()
    runsChanged()
  }

  function onHideRun(run) {
    api
      .hide('run', [run.run_uuid])
      .then(() => afterRunMutation(run))
      .catch((e) => setError(String(e.message)))
  }
  function onRestoreRun(run) {
    api
      .unhide('run', [run.run_uuid])
      .then(() => afterRunMutation(run))
      .catch((e) => setError(String(e.message)))
  }
  function onRunsDeleted(uuids) {
    if (selected && uuids.includes(selected.run_uuid)) closeRun()
    runsChanged()
  }
  // Hidden findings change the numbers and the status of their runs: read both again.
  function findingsChanged() {
    setFindingsRev((n) => n + 1)
    reloadFindings()
    if (selected && selected.run_uuid) {
      api
        .compare([selected.run_uuid])
        .then((c) => {
          const run = c && c.runs && c.runs[0]
          if (run && run.run_uuid) setSelected((s) => (s && s.run_uuid === run.run_uuid ? run : s))
        })
        .catch(() => {})
    }
    return fetchRuns()
  }
  function onHideFindings(ids) {
    return api
      .hide('finding', ids)
      .then(findingsChanged)
      .catch((e) => setError(String(e.message)))
  }
  // Findings under a permanent rule come back by taking the rule back, the others one by one.
  function onRestoreFindings(rows) {
    const rules = [...new Set(rows.map((f) => f.ignore_uuid).filter(Boolean))]
    const ids = rows.filter((f) => !f.ignore_uuid).map((f) => f.id)
    return Promise.all([...rules.map(api.ignoreUndo), ...(ids.length ? [api.unhide('finding', ids)] : [])])
      .catch((e) => setError(String(e.message)))
      .then(findingsChanged)
  }

  function exportCsv() {
    const columns = [
      { label: 'time', value: (r) => fmtDateTime(r.created_at) },
      { label: 'suite', value: (r) => r.suite },
      { label: 'target', value: (r) => r.target },
      { label: 'status', value: (r) => r.status },
      { label: 'passed', value: (r) => r.passed },
      { label: 'failed', value: (r) => r.failed },
      { label: 'skipped', value: (r) => r.skipped },
      { label: 'duration_ms', value: (r) => r.duration_ms },
      { label: 'origin', value: (r) => r.origin },
      { label: 'rps', value: (r) => (r.kpis && r.kpis.rps != null ? r.kpis.rps : '') },
      { label: 'error_pct', value: (r) => (r.kpis && r.kpis.error_pct != null ? r.kpis.error_pct : '') },
    ]
    downloadCsv(`sqa-runs-${area || 'all'}.csv`, toCsv(runs, columns))
  }

  // Opens the settings with the AI prompt of a suite; null when its section has no such page.
  const promptOf = (of) => {
    const page = 'settings-' + sectionOf(of)
    return sections.some((s) => (s.children || []).some((c) => c.key === page)) ? () => navigate(page) : null
  }

  // What the widgets of a result page get: all data and handlers in one object.
  const openDomains = admin && accountItems.some((i) => i.key === 'domains') ? () => navigate('domains') : null
  // Without a proven domain no test can start: the buttons stay grey, a click says why and leads there.
  // The same when the website in view lost its proof, so that no test starts for another one by mistake.
  const missing = missingProof({ local: localRuns, proven, ownership, main: effectiveTargetDomain })
  const siteUnproven = missing(site)
  const needsDomain = siteUnproven || provenDomains?.length === 0
  const whyNoStart = siteUnproven ? t('trig.proofMissing', { domain: site }) : t('trig.needDomain')
  // On the overview the quick start leads to the first proof; a website with results names itself instead.
  const lostProof =
    suite === '' && canAct && siteUnproven && (proven?.length || unproven.length || !localRuns) && sites.some((s) => s.site === site && s.runs > 0)
  const askDomain = needsDomain
    ? () => showHint(openDomains ? whyNoStart : whyNoStart + ' ' + t('qs.askAdmin'), openDomains && { label: t('qs.openDomains'), onClick: openDomains })
    : null
  const showsNoDomain = needsDomain && canAct && Boolean(START_KINDS[tool])
  const startBlocked = !canStartRun(START_KINDS[tool], { canTrigger, targetUnverified, localRuns })
  const ctx = {
    suite: area,
    loading,
    runs,
    site,
    sites,
    selected,
    findings,
    traces,
    includeHidden,
    canTrigger,
    aiReady,
    onAiSetup: admin ? () => openSettings('ai') : null,
    localRuns,
    effectiveTargetDomain,
    targetUuid: activeTargetUuid,
    targetUnverified,
    setIncludeHidden: changeIncludeHidden,
    setTraceModal,
    onSelect,
    fetchRuns: runsChanged,
    exportCsv,
    onExportRun,
    canAct,
    onHideRun: canAct ? onHideRun : null,
    onRestoreRun: canAct ? onRestoreRun : null,
    onAgain: canAct && !startBlocked ? onAgain : null,
    onCompare: hasRuns(area) ? (uuids) => navigate(comparesOf(area), 'new', false, { compareRuns: uuids }) : null,
    onRunsDeleted: canAct ? onRunsDeleted : null,
    onHideFindings: canAct ? onHideFindings : null,
    onIgnoreFindings: readOnly ? null : (rows, title) => setIgnoring({ rows, title }),
    findingsRev,
    aiNode,
    onRestoreFindings: canAct ? onRestoreFindings : null,
    noDomain: showsNoDomain,
    readOnly,
  }

  const exportMenu = selected && (
    <ActionMenu
      text={t('result.export')}
      icon="bi-download"
      className="btn btn-outline-secondary"
      items={[{ icon: 'bi-filetype-csv', label: t('result.csv'), onClick: () => onExportRun(selected) }]}
    >
      <PluginSlot name="export-actions" section={suite} run={selected} runs={runs} />
    </ActionMenu>
  )

  // Entries of plugins in the start dialogs and the settings; their runs are started like the others.
  const pluginTests =
    canTrigger || localRuns ? { start: startRun, canStart: !targetUnverified && !readOnly, targetUuid: activeTargetUuid, domain: loadTarget } : {}
  // The saved tests of QA or the load test. more: on the page "Tests" also the ways to add one that plugins bring.
  const savedTests = (of, more = {}) =>
    of === 'load' ? (
      <SavedTests
        key="load"
        manage={admin}
        load
        external={localRuns}
        reloadKey={specsReload}
        saving={savingTest}
        target={localRuns ? '' : loadTarget}
        onNeedDomain={askDomain}
        readOnly={readOnly}
        onRun={(s) => startRun('performance', { spec: s.uuid, target: localRuns ? s.target : loadTarget })}
        {...more}
      />
    ) : (
      <SavedTests
        key="qa"
        pickTemplate={pickTemplate}
        onTemplates={() => setPickTemplate(false)}
        manage={admin}
        schedules={(features || []).includes('schedule')}
        external={localRuns}
        reloadKey={specsReload}
        onRunQueued={runsChanged}
        onChanged={() => testsChanged()}
        saving={savingTest}
        onNeedDomain={askDomain}
        readOnly={readOnly}
        onRun={localRuns ? onRunSpec : undefined}
        {...pluginTests}
        {...more}
      />
    )
  const addPages = registry.pages
    .filter((p) => addsTest(p) && p.section === area)
    .map((p) => ({ icon: p.icon, label: inLanguage(p.label, lang), onClick: () => navigate(p.key) }))

  // What a plugin page gets from the core.
  const pageTarget = {
    domain: effectiveTargetDomain,
    domains: localRuns ? targetDomains || [] : sqaTargets.length > 1 ? sqaTargets.map((x) => x.domain) : null,
    unproven: localRuns ? unproven : [], // named in a choice, but locked
    pending: features === null || (localRuns && !targetDomains),
    unverified: !localRuns && targetUnverified,
    open: admin ? () => navigate('domains') : null,
  }
  // A plugin calls changed({ name, target }) when it starts to save a test and changed() when that ended, either way.
  const testsChanged = (saving) => {
    setSavingTest(saving && saving.name ? saving : null)
    if (!saving) setSpecsReload((n) => n + 1)
  }
  const pageTests = {
    changed: testsChanged,
    list: (kind) => savedTests(kind === 'load' ? 'load' : 'smoke'),
  }

  // The name of the page in the browser tab. A page opened from the navigation, or whose link is gone, starts at its heading.
  const name = pageName(t, sections, accountItems, navView)
  useEffect(() => {
    document.title = name ? `${name} · TestBalloon` : 'TestBalloon'
  }, [name])
  useEffect(() => watchDialogs(), [])
  const address = pathFor(route.view, route.run || route.compare)
  const lastAddress = useRef(address)
  useEffect(() => {
    if (lastAddress.current === address) return
    lastAddress.current = address
    if (main.current?.contains(document.activeElement) || document.querySelector('[aria-modal="true"]')) return
    document.getElementById('page-title')?.focus({ preventScroll: true })
  }, [address])

  if (expired) return null

  return (
    <ProofContext.Provider value={{ missing, open: openDomains }}>
      <a
        className="sqa-skip"
        href="#content"
        onClick={(e) => {
          e.preventDefault()
          main.current.focus()
        }}
      >
        {t('nav.skip')}
      </a>
      <TopNav
        sections={sections}
        accountItems={accountItems}
        active={navView}
        onSelect={openView}
        passwordUrl={passwordUrl}
        dialogs={admin ? registry.dialogs : []}
        onDialog={setDialog}
        edition={edition}
      />

      <main id="content" ref={main} tabIndex={-1} className="sqa-content">
        {/* Phone sub-item nav (desktop uses the sidebar tree): pills for the active section's sub-pages. */}
        <SubNav sections={sections} active={suite} onSelect={openView} />
        <AreaHead sections={sections} active={navView} name={name}>
          {(hasRuns(area) || (page && addsTest(page))) && <SiteMenu sites={sites} value={site} onChange={changeSite} />}
          {START_KINDS[tool] && canAct && (
            <button
              type="button"
              className="btn btn-primary sqa-start"
              aria-label={t('trig.start')}
              title={askDomain ? whyNoStart : t('trig.start')}
              aria-disabled={needsDomain || undefined}
              disabled={startBlocked && !needsDomain}
              onClick={askDomain || (() => startRun(START_KINDS[tool], { section: tool, target: loadTarget }))}
            >
              <i className="bi bi-play-fill" aria-hidden="true"></i>
              <span className="d-none d-sm-inline">{t('trig.start')}</span>
            </button>
          )}
        </AreaHead>
        {showsNoDomain && <NoDomain text={whyNoStart} onOpen={openDomains} />}
        {suite === '' && sites.length > 1 && (
          <div className="d-flex justify-content-end mb-3">
            <SiteMenu sites={sites} value={site} onChange={changeSite} />
          </div>
        )}
        {lostProof && <ProofNote site={site} />}
        {error && (
          <div className="alert alert-warning" role="alert">
            {requestErrText(t, error)}
          </div>
        )}
        {runMissing && (
          <div className="alert alert-warning" role="alert">
            {t('runs.missing')}
          </div>
        )}

        <PluginNotice />

        {pluginView ? (
          <>
            {addsTest(page) && (
              <button type="button" className="sqa-text-btn mb-2" onClick={() => navigate(navView)}>
                <i className="bi bi-arrow-left" aria-hidden="true"></i> {t('tests.back')}
              </button>
            )}
            <PluginPage view={suite} readOnly={readOnly} target={pageTarget} tests={pageTests} />
          </>
        ) : testsSection(suite) ? (
          savedTests(area, { site, addPages })
        ) : reportsSection(suite) ? (
          route.report === 'section' ? (
            <>
              <div className="sqa-result-bar">
                <button type="button" className="sqa-text-btn" onClick={() => navigate(suite)}>
                  <i className="bi bi-arrow-left" aria-hidden="true"></i> {t('rep.back')}
                </button>
              </div>
              <PluginSlot name="section-head" section={area} target={site} runs={runs} run={null} loading={loading} />
              {loading && !runs.length ? (
                <p className="sqa-muted" aria-busy="true">
                  {t('runs.loading')}
                </p>
              ) : (
                <ProductView page="section" suite={area} ctx={ctx} />
              )}
            </>
          ) : (
            <Reports
              key={area}
              section={area}
              site={site}
              runs={loading && !runs.length ? null : runs}
              onExportRun={onExportRun}
              onExportRuns={exportCsv}
              onOpenRun={onSelect}
              openSource={edition === 'edition.os'}
              onPrint={(type, id) =>
                type === 'section'
                  ? navigate(suite, '', false, { report: 'section', print: true })
                  : navigate(type === 'run' ? area : comparesOf(area), id, false, { print: true })
              }
            />
          )
        ) : suite === 'settings' && (localInfo === undefined || !admin) ? null : suite === 'settings' ? (
          <SettingsSearch>
            <Settings card={settingsCard} local={localRuns} readOnly={readOnly} onAiReady={setAiReady} />
            <Notices open={settingsCard === 'notices'} readOnly={readOnly} accountEmail={localInfo?.email} />
            <Pairing open={settingsCard === 'pairing'} readOnly={readOnly} />
            <EngineCard open={settingsCard === 'engine'} readOnly={readOnly} />
            <PluginSlot name="settings" readOnly={readOnly} />
          </SettingsSearch>
        ) : compareSource ? (
          features !== null && (
            <CompareView
              section={compareOf}
              source={compareSource}
              includeHidden={includeHidden}
              readOnly={readOnly}
              aiReady={aiReady}
              backLabel={t(compareSource.runs ? 'cmp.backPick' : 'cmp.backList')}
              onBack={() => {
                if (compareSource.runs) setCompareSel(compareSource.runs)
                navigate(suite, compareSource.runs ? 'new' : '')
              }}
              onSaved={(uuid) => navigate(suite, uuid, true)}
              onOpenAiSettings={admin ? () => openSettings('ai') : null}
            />
          )
        ) : compareSection(suite) && route.compare ? (
          <ComparePick
            section={compareOf}
            selected={compareSel}
            onSelected={setCompareSel}
            readOnly={readOnly}
            onCompare={(uuids) => navigate(suite, 'new', false, { compareRuns: uuids })}
            onBack={() => navigate(suite)}
          />
        ) : compareSection(suite) ? (
          <CompareList
            key={suite}
            section={compareSection(suite)}
            readOnly={readOnly}
            onOpen={(uuid) => navigate(suite, uuid)}
            onNew={() => {
              setCompareSel([])
              navigate(suite, 'new')
            }}
          />
        ) : TOOL_SETTINGS[suite] ? (
          <ToolSettings
            key={suite}
            kind={TOOL_SETTINGS[suite]}
            local={localRuns}
            targetUuid={activeTargetUuid}
            targets={sqaTargets}
            domain={effectiveTargetDomain}
            readOnly={readOnly}
          />
        ) : suite === 'runner' ? (
          runnerOn ? (
            <RunnerPanel readOnly={readOnly} intro={controlHint('runs')} />
          ) : null
        ) : suite === 'domains' ? (
          localRuns ? (
            <DomainsPanel readOnly={readOnly} proofFor={proofFor} site={listOf} onSite={openPages}>
              <Pages key={listOf} only={listOf} readOnly={readOnly} openSource={edition === 'edition.os'} {...(readOnly ? {} : pluginTests)} />
            </DomainsPanel>
          ) : (
            registry.control && (
              <>
                <registry.control.Domains targets={sqaTargets} readOnly={readOnly} onChanged={loadSqaTargets} />
                {controlOn && admin && (
                  <div className="mt-4">
                    <Pages view={listOf || site} readOnly={readOnly} intro={controlHint('pages')} targets={sqaTargets} {...(readOnly ? {} : pluginTests)} />
                  </div>
                )}
              </>
            )
          )
        ) : MONITOR_TABS.some(([view]) => view === suite) ? (
          <>
            <nav className="nav nav-tabs mb-3" aria-label={t('mon.tabs')}>
              {MONITOR_TABS.map(([view, label]) => (
                <button
                  key={view}
                  type="button"
                  className={'nav-link' + (view === suite ? ' active' : '')}
                  aria-current={view === suite ? 'page' : undefined}
                  onClick={() => navigate(view)}
                >
                  {t(label)}
                </button>
              ))}
            </nav>
            {suite === 'monitoring' ? (
              <MonitorPanel
                readOnly={readOnly}
                onOpenDomains={admin ? () => navigate('domains') : null}
                onOpenSettings={session && admin ? () => openSettings('notices') : null} // rights are known only then
              />
            ) : (
              <MoodlePanel readOnly={readOnly} aiReady={aiReady} onOpenSettings={admin ? () => openSettings('pairing') : null} />
            )}
          </>
        ) : suite === 'status' ? (
          <StatusPanel />
        ) : suite === 'deleted' ? (
          <DeletedRuns />
        ) : suite === 'account' ? (
          localInfo ? (
            <AccountPanel info={localInfo} />
          ) : (
            <PluginSlot name="account" />
          )
        ) : suite === '' ? (
          <Overview
            runs={runs}
            news={news}
            managed={!localInfo}
            targetUuid={activeTargetUuid}
            targetUnverified={targetUnverified}
            onOpen={navigate}
            lost={route.lost}
            domains={lostProof ? null : provenDomains}
            onOpenDomains={viewOnly ? null : openDomains}
            onOpenPairing={() => openSettings('pairing')}
            onEngineSetup={admin ? () => openSettings('engine') : null}
            onRunsChanged={runsChanged}
            readOnly={viewOnly || !admin}
            access={access}
            known={localInfo !== undefined}
            onNeedDomain={askDomain}
            onStartSuite={localRuns && canStartSuite(access) ? () => startRun('suite', { target: effectiveTargetDomain }) : null}
          />
        ) : (
          <>
            {selected && <PluginSlot name="section-head" section={suite} target={site} runs={runs} run={selected} loading={loading} />}
            {route.run && selected && (
              <PluginSlot name="section-bar" section={suite} target={site} runs={runs} run={selected} loading={loading} {...(canAct ? pluginTests : {})} />
            )}
            {/* The tile stays in place, below it the runs or the opened one; tile and result join into one box. */}
            {/* The keys must differ: with the same key twice React leaves the closed run on the page. */}
            <ProductView
              suite={suite}
              ctx={{
                ...ctx,
                open: runMissing ? '' : route.run,
                runMenus: (
                  <>
                    {exportMenu}
                    <span ref={setAiNode} />
                  </>
                ),
                onClose: () => navigate(suite),
              }}
            />
            {route.run && selected && <ProductView key={selected.run_uuid} page="run" suite={suite} ctx={ctx} />}
            {route.run && endedRun && <EndedRun log={endedRun} onAgain={ctx.onAgain} />}
            {route.run && selected && (selected.status === 'cancelled' || selected.suite === 'load') && (
              <RunLog key={`log-${selected.run_uuid}`} run={selected.run_uuid} card />
            )}
            {selected && <PluginSlot name="run-detail" run={selected} runs={runs} readOnly={readOnly} />}
          </>
        )}
      </main>
      <TraceModal open={!!traceModal} href={traceModal?.href} label={traceModal?.label} onClose={() => setTraceModal(null)} />
      {/* In-dashboard run triggers: confirm modal + queued/completion toast, rendered app-wide
          so the completion notification shows wherever the user has navigated. */}
      {runTriggerUi}
      {ignoring && (
        <IgnoreDialog
          {...ignoring}
          onClose={() => setIgnoring(null)}
          onDone={() => {
            setIgnoring(null)
            findingsChanged()
          }}
        />
      )}
      <PluginSlot name="overlay" />

      {/* Footer: legal notice and links. */}
      <footer className="sqa-footer">
        <div className="d-flex flex-wrap align-items-center justify-content-center gap-2 gap-md-3">
          <span className="sqa-muted small">{t('foot.copyright')}</span>
          <PluginSlot name="footer" />
          <a className="link-secondary p-1" href={PROJECT_URL} target="_blank" rel="noopener noreferrer" aria-label={t('foot.github')} title={t('foot.github')}>
            <i className="bi bi-github" aria-hidden="true"></i>
          </a>
          {edition === 'edition.unlicensed' && (
            <button type="button" className="btn btn-link btn-sm p-0" onClick={() => navigate('settings')}>
              {t('foot.license')}
            </button>
          )}
          {edition === 'edition.os' && (
            <a className="small" href={accessLink(lang)} target="_blank" rel="noopener noreferrer">
              {t('foot.enterprise')}
            </a>
          )}
        </div>
      </footer>
      {dialog && <PluginDialog name={dialog} onClose={closeDialog} />}
      {/* Beside the app root, so the print styles of an overlay can leave out everything else. */}
      {createPortal(<PluginSlot name="ai-overlay" ready={aiReady} onSetup={() => openSettings('ai')} promptOf={promptOf} />, document.body)}
    </ProofContext.Provider>
  )
}
