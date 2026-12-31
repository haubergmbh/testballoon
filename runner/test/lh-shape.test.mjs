// Schema-guard + extraction/budget tests for the lighthouse runner's pure helpers. No browser — pure logic, runs in the lightweight CI gate (node --test) alongside the build.
// Proves the guard that decides schema_ok trips on a Lighthouse format change (instead of a silent green),
// and that budgets are evaluated with the right direction (score=min, CWV=max) and severity-by-distance.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  lhShapeOk,
  lhVersion,
  extractScores,
  scoreParts,
  extractCWV,
  evaluateBudgets,
  opportunityFindings,
  auditPlaces,
  countSeverities,
  pageErrorFinding,
  LH_CATEGORIES,
} from '../lib/lh-shape.mjs'

const wellFormed = {
  lighthouseVersion: '13.9.1',
  categories: {
    performance: { score: 0.72 },
    seo: { score: 0.95 },
    'best-practices': { score: 1 },
    accessibility: { score: 0.5 }, // present in raw lhr but must NEVER be surfaced by us
  },
  audits: {
    'largest-contentful-paint': { numericValue: 4200.4, score: 0.3 },
    'cumulative-layout-shift': { numericValue: 0.23, score: 0.4 },
    'total-blocking-time': { numericValue: 150, score: 0.9 },
    'first-contentful-paint': { numericValue: 1700, score: 0.95 },
    'speed-index': { numericValue: 3000, score: 0.8 },
    'unused-javascript': { title: 'Reduce unused JavaScript', score: 0.4, details: { overallSavingsMs: 1200, overallSavingsBytes: 51200 } },
    'uses-text-compression': { title: 'Enable text compression', score: 0.1, details: { overallSavingsBytes: 10240 } },
    'color-contrast': { title: 'Contrast', score: 0.0 }, // a plain failing audit, no savings
    viewport: { title: 'Has viewport', score: 1 }, // passing — must not appear
  },
}

test('lhShapeOk: categories+audits objects are schema-valid', () => {
  assert.equal(lhShapeOk(wellFormed), true)
  assert.equal(lhShapeOk({ categories: {}, audits: {} }), true)
})

test('lhShapeOk: missing categories/audits trips the guard (drift)', () => {
  assert.equal(lhShapeOk({ audits: {} }), false)
  assert.equal(lhShapeOk({ categories: {} }), false)
  assert.equal(lhShapeOk({ categories: null, audits: {} }), false)
  assert.equal(lhShapeOk(null), false)
  assert.equal(lhShapeOk({}), false)
})

test('lhVersion: reads lighthouseVersion, null when absent', () => {
  assert.equal(lhVersion(wellFormed), '13.9.1')
  assert.equal(lhVersion({ categories: {}, audits: {} }), null)
  assert.equal(lhVersion(null), null)
})

test('extractScores: 0..1 → 0..100 int, null preserved, accessibility never surfaced', () => {
  const s = extractScores(wellFormed)
  assert.equal(s.performance, 72)
  assert.equal(s.seo, 95)
  assert.equal(s['best-practices'], 100)
  assert.equal('accessibility' in s, false) // hard guard
  assert.deepEqual(Object.keys(s).sort(), [...LH_CATEGORIES].sort())
})

test('extractScores: even if accessibility is explicitly requested it is dropped', () => {
  const s = extractScores(wellFormed, ['performance', 'accessibility'])
  assert.equal(s.performance, 72)
  assert.equal('accessibility' in s, false)
})

test('scoreParts: weights and points of the audits that count', () => {
  const lhr = {
    categories: {
      seo: {
        score: 0.75,
        auditRefs: [
          { id: 'a', weight: 1 },
          { id: 'b', weight: 3 },
          { id: 'c', weight: 0 },
          { id: 'd', weight: 2 },
        ],
      },
      accessibility: { score: 1, auditRefs: [{ id: 'a', weight: 1 }] },
      performance: { score: null },
    },
    audits: { a: { score: 0 }, b: { score: 1 }, c: { score: 0 }, d: { score: null } },
  }
  assert.deepEqual(scoreParts(lhr), { seo: { weight: 4, points: 3, audits: { a: [1, 0] } } })
  assert.deepEqual(scoreParts(wellFormed), {})
})

test('extractCWV: numeric values keyed by budget-key; cls keeps precision, others rounded ms', () => {
  const c = extractCWV(wellFormed)
  assert.equal(c.lcp_ms, 4200)
  assert.equal(c.cls, 0.23)
  assert.equal(c.tbt_ms, 150)
  assert.equal(c.fcp_ms, 1700)
  assert.equal(c.si_ms, 3000)
})

test('evaluateBudgets: score budgets are minimums; severity by distance', () => {
  const scores = { performance: 72, seo: 95 }
  // 72 < 90, miss by 18 (≤20) ⇒ medium; 72 < 95 miss by 23 (>20) ⇒ high
  const medium = evaluateBudgets(scores, {}, { performance: 90 }, 'u')
  assert.equal(medium.length, 1)
  assert.equal(medium[0].severity, 'medium')
  assert.equal(medium[0].reference, 'score:performance')
  const high = evaluateBudgets(scores, {}, { performance: 95 }, 'u')
  assert.equal(high[0].severity, 'high')
  // met budget ⇒ no finding
  assert.equal(evaluateBudgets(scores, {}, { seo: 90 }, 'u').length, 0)
})

test('evaluateBudgets: CWV budgets are maximums; >1.5× ⇒ high', () => {
  const cwv = { lcp_ms: 4200, cls: 0.23 }
  const over = evaluateBudgets({}, cwv, { lcp_ms: 2500, cls: 0.1 }, 'u')
  // 4200 > 2500*1.5(3750) ⇒ high ; 0.23 > 0.1*1.5(0.15) ⇒ high
  assert.equal(over.length, 2)
  assert.ok(over.every((f) => f.severity === 'high'))
  // near-miss ⇒ medium: 4200 ≤ 3000*1.5(4500)
  const near = evaluateBudgets({}, cwv, { lcp_ms: 3000 }, 'u')
  assert.equal(near[0].severity, 'medium')
})

test('evaluateBudgets: null budget = record-only (skipped); empty budgets ⇒ []', () => {
  assert.equal(evaluateBudgets({ performance: 10 }, {}, { performance: null }, 'u').length, 0)
  assert.equal(evaluateBudgets({ performance: 10 }, {}, {}, 'u').length, 0)
  assert.equal(evaluateBudgets({ performance: 10 }, {}, null, 'u').length, 0)
})

test('opportunityFindings: failing audits only, sorted by savings, metrics excluded, capped', () => {
  const f = opportunityFindings(wellFormed, 'u')
  // unused-javascript (1200ms+50KB), uses-text-compression (10KB), color-contrast (0) — CWV metric audits excluded, viewport (passing) excluded
  const names = f.map((x) => x.name)
  assert.ok(names.includes('Reduce unused JavaScript'))
  assert.ok(names.includes('Enable text compression'))
  assert.ok(names.includes('Contrast'))
  assert.equal(names.includes('Has viewport'), false)
  // no CWV metric audit leaked in as a finding
  assert.equal(
    f.some((x) => x.reference === 'audit:largest-contentful-paint'),
    false,
  )
  // sorted by savings desc: unused-js first
  assert.equal(f[0].name, 'Reduce unused JavaScript')
  // severity: score<0.5 ⇒ low, else info
  assert.equal(f.find((x) => x.name === 'Reduce unused JavaScript').severity, 'low')
  // cap respected
  assert.ok(opportunityFindings(wellFormed, 'u', 1).length === 1)
})

test('countSeverities: buckets findings into the shared scale', () => {
  const c = countSeverities([{ severity: 'high' }, { severity: 'high' }, { severity: 'low' }, { severity: 'info' }])
  assert.equal(c.high, 2)
  assert.equal(c.low, 1)
  assert.equal(c.info, 1)
  assert.equal(c.critical, 0)
  assert.equal(c.medium, 0)
})

test('a page that could not be audited becomes a finding', () => {
  assert.equal(pageErrorFinding(wellFormed, 'u'), null)
  assert.equal(pageErrorFinding({ ...wellFormed, runtimeError: { code: 'NO_ERROR', message: '' } }, 'u'), null)
  const f = pageErrorFinding({ runtimeError: { code: 'ERRORED_DOCUMENT_REQUEST', message: 'Status code: 404' } }, 'u')
  assert.equal(f.severity, 'high')
  assert.equal(f.reference, 'error:ERRORED_DOCUMENT_REQUEST')
})

test('auditPlaces: snippet or address, at most three, without query strings, logins or field values', () => {
  assert.deepEqual(
    auditPlaces({
      type: 'table',
      items: [
        { node: { type: 'node', snippet: '<input type="text"\n value="secret" id="a">' } },
        { url: 'https://user:pw@x.example/a.js?token=1#z', wastedBytes: 5 },
        { source: { type: 'node', snippet: '<a href="/p?session=9">' } },
        { url: 'https://x.example/fourth.js' },
      ],
    }),
    ['<input type="text" value="" id="a">', 'https://x.example/a.js', '<a href="/p">'],
  )
  // Insight audits nest their tables in a list; labels that are no address are left out.
  assert.deepEqual(auditPlaces({ type: 'list', items: [{ type: 'table', items: [{ url: 'Unattributable' }, { url: 'https://x.example/b.css' }] }] }), [
    'https://x.example/b.css',
  ])
  assert.deepEqual(auditPlaces({ items: [{ source: 'X-Robots-Tag: noindex' }] }), ['X-Robots-Tag: noindex'])
  for (const none of [undefined, null, {}, { items: null }, { items: ['x', 1] }]) assert.deepEqual(auditPlaces(none), [])
  assert.equal(auditPlaces({ items: [{ node: { snippet: '<p>' + 'x'.repeat(999) } }] })[0].length, 200)
})

test('opportunityFindings: a blocked page is never cut off by the cap', () => {
  const audits = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['a' + i, { score: 0, title: 'A' + i, details: { overallSavingsMs: 100 + i } }]))
  audits['is-crawlable'] = { score: 0, title: 'Blocked', details: { items: [{ source: { snippet: '<meta name="robots" content="noindex">' } }] } }
  audits['http-status-code'] = { score: 0, title: 'Error code' }
  const out = opportunityFindings({ audits }, 'u')
  assert.equal(out.length, 25)
  assert.deepEqual(
    out.slice(0, 2).map((f) => f.reference),
    ['audit:is-crawlable', 'audit:http-status-code'],
  )
  assert.equal(out[0].detail, 'Blocked\nAt: <meta name="robots" content="noindex">')
  assert.equal(out[2].reference, 'audit:a29')
})
