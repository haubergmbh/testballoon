// The sections with the shared result page: model plus texts, turned into what ResultWidget draws.
// view(run, findings, tools) → { state, headline, detail?, partial?, lab, parts, metrics?, items, risk?, causes?, trend? }; findings is
// null when loading failed. partial: the detail says what the result does not cover. trend: the values drawn over time, by default the parts.
import { SCORE_LIMIT, auditId, byNeed, seoResult } from './seoresult.js'
import { AUDITS } from './audits.js'
import { RISK_LIMIT, STATE, a11yResult, findText, securityResult } from './findingsresult.js'
import { A11Y_FINDINGS, SECURITY_FINDINGS } from './knownfindings.js'
import { explain } from './texts.js'
import { isPageError, loadResult, pageErrors, qaResult } from './runresult.js'
import { loadVerdict } from './loadtest.js'
import { zoneNames } from './zones.js'
import { isStopped, stoppedText } from './checks.js'

const TERMS = { lcp_ms: 'LCP', tbt_ms: 'TBT', fcp_ms: 'FCP', si_ms: 'Speed Index', cls: 'CLS' }

// reference of an own limit: score:<part> or metric:<value>
function limitTitle(reference, t) {
  const key = reference.split(':')[1]
  return t('seo.limitTitle', { name: t((TERMS[key] ? 'seo.m.' : 'seo.part.') + key) })
}

function explained([, why, todo], who, t) {
  return [
    [t('res.why'), why],
    [t('res.todo'), todo],
    [t('res.who'), who && t('res.who.' + who)],
  ]
}

const MAX_PAGES = 5
export const pagePath = (url) => {
  try {
    const u = new URL(url)
    return u.pathname + u.search
  } catch {
    return String(url || '')
  }
}
const pageList = (pages, t) => (pages.length > MAX_PAGES ? [...pages.slice(0, MAX_PAGES), t('res.morePages', { n: pages.length - MAX_PAGES })] : pages)

function seoView(run, findings, { t, number }) {
  const res = seoResult(run, findings || [])
  const format = { sec: (v) => number(v / 1000, 1) + ' s', ms: (v) => number(v) + ' ms', num: (v) => number(v, 2) }
  const several = res.pages.length > 1
  const weakest = [...res.pages].sort(byNeed)[0]
  const partLabel = (key) => t('seo.part.' + key)
  const texts = (item) => {
    if (item.kind === 'error') return [t('res.errorTitle'), t('res.errorWhy'), t('res.errorTodo')]
    if (item.kind === 'limit') {
      return [limitTitle(item.id, t), t('seo.limitWhy'), t('seo.limitTodo')]
    }
    return item.audit ? explain(t, 'audit.' + item.id) : [item.finding.name]
  }
  const items = res.items.map((item) => {
    const text = texts(item)
    const effect = [
      item.ms >= 100 && t('res.saveMs', { n: number(item.ms / 1000, 1) }),
      item.kb > 0 && t('res.saveKb', { n: item.kb >= 1024 ? number(item.kb / 1024, 1) + ' MB' : number(item.kb) + ' KB' }),
    ]
    return {
      key: item.finding.id,
      id: item.id,
      findingId: item.finding.id,
      state: item.state,
      title: text[0],
      hideIds: item.kind === 'audit' ? item.ids : null,
      rows: [
        ...explained(text, item.audit && item.audit.who, t),
        [t('res.effect'), effect.filter(Boolean).join(', ')],
        [t('res.pages'), several && pageList(item.pages, t)],
        [t('res.where'), item.places],
        [t('res.tech'), [item.id + (item.kind === 'audit' ? '' : ' · ' + item.finding.detail)]],
      ],
    }
  })
  return {
    state: res.state,
    headline: t(res.headline, res.vars),
    lab: t('seo.lab.' + res.device),
    items,
    count:
      several &&
      weakest.state !== 'ok' &&
      (weakest.error
        ? t('res.worstError', { page: pagePath(weakest.url) })
        : weakest.scores[weakest.part] < SCORE_LIMIT.good &&
          t('res.worstPage', { page: pagePath(weakest.url), part: partLabel(weakest.part), n: weakest.scores[weakest.part] })),
    startOnly: several,
    // The tile on the overview shows what decided the light, also when that is another page.
    lead:
      res.parts.some((p) => p.state === res.state) || !weakest.part
        ? null
        : { value: weakest.scores[weakest.part], raw: weakest.scores[weakest.part], unit: t('res.of100'), label: partLabel(weakest.part), limit: SCORE_LIMIT },
    parts: res.parts.map((p) => ({
      key: p.key,
      label: partLabel(p.key),
      state: p.state,
      value: p.value,
      raw: p.value,
      unit: t('res.of100'),
      limit: SCORE_LIMIT,
      max: 100,
      hint: t('seo.hint.' + p.key),
      note: p.blocker && p.value >= SCORE_LIMIT.poor && t('seo.blocker', { n: p.value, title: items.find((i) => i.id === p.blocker).title }),
    })),
    metrics: res.metrics.map((m) => ({ ...m, label: t('seo.m.' + m.key), term: TERMS[m.key], format: format[m.fmt] })),
  }
}

// Tool descriptions may contain markup (ZAP); only their text is shown.
const plain = (text) =>
  String(text || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600)

// The page with the most serious findings, null when only one page has any.
const SERIOUS = { critical: 1e6, high: 1e6, medium: 1e3 }
export function pageWithMost(findings) {
  const pages = new Map()
  for (const f of findings || []) {
    if (!f || f.hidden || !f.url || f.tool !== 'axe') continue
    const p = pages.get(f.url) || { url: f.url, names: new Set(), weight: 0 }
    if (!p.names.has(f.name)) p.weight += SERIOUS[f.severity] || 1
    p.names.add(f.name)
    pages.set(f.url, p)
  }
  if (pages.size < 2) return null
  const top = [...pages.values()].sort((a, b) => b.weight - a.weight)[0]
  return { url: top.url, n: top.names.size }
}

const findingsView =
  (model, prefix) =>
  (run, findings, { t }) => {
    const res = model(run, findings)
    const items = res.items.map((item) => {
      const own = item.kind === 'finding' ? null : item.kind === 'error' ? 'res.error' : 'sec.incomplete'
      const text = own ? [t(own + 'Title'), t(own + 'Why'), t(own + 'Todo')] : item.text ? explain(t, 'finding.' + item.text.id) : [item.name]
      return {
        key: item.key,
        state: item.state,
        title: text[0],
        findingId: item.ids[0],
        hideIds: own ? null : item.ids,
        rows: [
          ...explained(text, !own && item.text && item.text.who, t),
          [t('res.original'), !own && !item.text && plain(item.detail)],
          [t('res.where'), item.places],
          [t('res.pages'), item.morePages ? [...item.pages, t('res.morePages', { n: item.morePages })] : item.pages],
          [t('res.tech'), item.tech],
        ],
      }
    })
    const most = pageWithMost(findings)
    return {
      state: res.state,
      headline: t(res.headline),
      lab: t(prefix + '.lab'),
      items,
      count: most && t(most.n === 1 ? 'res.mostFound1' : 'res.mostFound', { page: pagePath(most.url), n: most.n }),
      parts: res.parts.map((p) => ({
        ...p,
        raw: p.value,
        label: t(`${prefix}.part.${p.key}`),
        hint: t(`${prefix}.hint.${p.key}`),
        unit: p.value > 1 ? t('res.kinds') : '',
        opens: p.value > 0 && { items: STATE[p.key] },
      })),
      risk: res.risk,
      causes: res.causes,
      trend: res.risk == null ? [] : [{ key: 'risk', label: t('res.risk'), raw: res.risk, state: res.state, limit: RISK_LIMIT, max: 100 }],
    }
  }

function loadView(run, findings, { t, number }) {
  const res = loadResult(run)
  const verdict = loadVerdict(run)
  const missing = (run.kpis && run.kpis.missing_zones) || []
  const format = {
    errors: (v) => number(v, 1) + ' %',
    response: (v) => (v >= 1000 ? number(v / 1000, 1) + ' s' : number(v) + ' ms'),
    throughput: (v) => number(v, 1) + '/s',
  }
  return {
    state: res.state,
    headline: t(res.headline),
    detail: missing.length
      ? t('load.missingZones', { zones: zoneNames(t, missing.join(', ')) })
      : verdict && t(verdict.key, { n: verdict.limit, time: verdict.time }),
    partial: missing.length > 0,
    lab: t('load.lab'),
    parts: res.parts.map((p) => ({
      ...p,
      raw: p.value,
      value: format[p.key](p.value),
      format: format[p.key],
      ...(p.key === 'errors' ? { ceiling: 100 } : {}),
      label: t('load.part.' + p.key),
      hint: t('load.hint.' + p.key),
    })),
    items: res.advice.map((key) => {
      const part = res.parts.find((p) => p.key === key)
      return {
        key,
        state: part ? part.state : res.state,
        title: t('load.a.' + key),
        rows: explained(['', t(`load.a.${key}Why`), t(`load.a.${key}Todo`)], 'devhost', t),
      }
    }),
  }
}

const QA_OPENS = { failed: { checks: 'failed' }, flaky: { checks: 'flaky' }, passed: { checks: 'ok' }, errors: { items: 'warn' } }
const SHOWN = 5 // addresses and messages per item

function qaView(run, findings, { t }) {
  const res = qaResult(run, findings)
  const failed = (findings || [])
    .filter((f) => f && !f.hidden && ['critical', 'high'].includes(f.severity) && !isPageError(f))
    .map((f) => ({
      key: f.id,
      findingId: f.id,
      state: 'down',
      title: findingTitle('smoke', f),
      hideIds: [f.id],
      rows: [...explained(['', t('qa.failedWhy'), t('qa.failedTodo')], 'dev', t), [t('res.where'), f.url ? [f.url] : []], [t('res.original'), plain(f.detail)]],
    }))
  const flaky = res.parts.some((p) => p.key === 'flaky' && p.value > 0)
    ? [{ key: 'flaky', state: 'warn', title: t('qa.flakyTitle'), rows: explained(['', t('qa.flakyWhy'), t('qa.flakyTodo')], 'dev', t) }]
    : []
  const some = (list) => (list.length > SHOWN ? [...list.slice(0, SHOWN), t('res.morePages', { n: list.length - SHOWN })] : list)
  const errors = pageErrors(findings).map((e) => ({
    key: 'page-' + e.key,
    findingId: e.ids[0],
    state: e.state,
    title: t(`qa.e.${e.key}`),
    hideIds: e.ids,
    rows: [
      ...explained(['', t(`qa.e.${e.key}Why`), t(`qa.e.${e.key}Todo`)], 'dev', t),
      [t(['server', 'link', 'missing'].includes(e.key) ? 'res.where' : 'res.pages'), some(e.urls)],
      [t('qa.linkedFrom'), some(e.from)],
      [t('res.tech'), some(e.details.map(plain))],
    ],
  }))
  return {
    state: res.state,
    headline: t(res.headline),
    lab: t('qa.lab'),
    count: res.parts.length ? t('chk.passed', { n: run.passed || 0, total: (run.passed || 0) + (run.failed || 0) }) : '',
    items: [...failed, ...flaky, ...errors],
    parts: res.parts.map((p) => ({
      ...p,
      raw: p.value,
      label: t('qa.part.' + p.key),
      hint: t('qa.hint.' + p.key),
      opens: p.value > 0 && QA_OPENS[p.key],
    })),
    trend: res.parts.length
      ? [{ key: 'passrate', label: t('qa.passrate'), max: 100, state: res.state, raw: Math.floor((100 * run.passed) / (run.passed + run.failed)) }]
      : [],
  }
}

// The plain name of a stored finding, as its result page calls it.
export function findingTitle(section, f, t) {
  const texts = { security: SECURITY_FINDINGS, accessibility: A11Y_FINDINGS }[section]
  const known = texts ? findText(texts, f) : null
  if (known) return t(`finding.${known.id}.title`)
  const ref = String(f.reference || '')
  if (texts || section === 'lighthouse') {
    if (ref.startsWith('error:')) return t('res.errorTitle')
    if (ref === 'scan-incomplete') return t('sec.incompleteTitle')
  }
  if (section === 'lighthouse' && /^(score|metric):/.test(ref)) return limitTitle(ref, t)
  return section === 'lighthouse' && Object.hasOwn(AUDITS, auditId(f)) ? t(`audit.${auditId(f)}.title`) : String(f.name || '').replace(/^Test failed: /, '')
}

const COUNTS = { better: 'res.better', worse: 'res.worse', same: 'res.same', higherIsBetter: false, historyHint: 'res.historySame' }

const SECTIONS = {
  seo: {
    question: 'seo.question',
    view: seoView,
    better: 'seo.better',
    worse: 'seo.worse',
    same: 'seo.same',
    higherIsBetter: true,
    historyHint: 'res.historyHint',
    metrics: 'seo.metrics',
    metricsStart: 'seo.metricsStart',
    metricsHint: 'seo.metricsHint',
    passedHint: 'seo.passed',
  },
  a11y: { question: 'a11y.question', view: findingsView(a11yResult, 'a11y'), ...COUNTS },
  load: { question: 'load.question', view: loadView, historyHint: 'load.historyHint' },
  qa: { question: 'qa.question', view: qaView, historyHint: 'qa.historyHint' },
  security: { question: 'sec.question', view: findingsView(securityResult, 'sec'), ...COUNTS },
}

// A stopped run shows what it found, but nothing that reads as a verdict on the website.
const withStopped = (view) => (run, findings, tools) => {
  const res = view(run, findings, tools)
  if (!isStopped(run)) return res
  return {
    ...res,
    state: 'unknown',
    headline: [tools.t('st.cancelled'), stoppedText(run, tools.t)].filter(Boolean).join(': '),
    detail: '',
    risk: undefined,
    causes: undefined,
    trend: [],
    parts: res.parts.map((p) => (p.state === 'ok' ? { ...p, state: '' } : p)),
  }
}

export const RESULT_SECTIONS = Object.fromEntries(Object.entries(SECTIONS).map(([key, s]) => [key, { ...s, view: withStopped(s.view) }]))
