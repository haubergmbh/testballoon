// Traffic light and result model of the SEO & speed section.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rate, scalePosition, worst } from '../src/rating.js'
import { comparableRuns } from '../src/comparable.js'
import { byNeed, describeFinding, pageStates, parseDetail, seoResult } from '../src/seoresult.js'
import { AUDITS } from '../src/audits.js'
import { DICT } from '../src/i18n.js'

const run = (over = {}, kpis = {}) => ({
  run_uuid: 'a',
  target: 'https://x.example/',
  created_at: '2026-12-24T08:00:00Z',
  hidden: false,
  kpis: { scores: { performance: 95, seo: 100, 'best-practices': 96 }, cwv: { lcp_ms: 2000, cls: 0 }, ...kpis },
  ...over,
})
const audit = (id, over = {}) => ({ id, name: id, severity: 'low', reference: 'audit:' + id, detail: id, hidden: false, ...over })

test('rate: limits belong to the better state, in both directions; missing is unknown', () => {
  const score = { good: 90, poor: 50 }
  assert.deepEqual(
    [100, 90, 89, 50, 49, 0].map((v) => rate(v, score)),
    ['ok', 'ok', 'warn', 'warn', 'down', 'down'],
  )
  const lcp = { good: 2500, poor: 4000 }
  assert.deepEqual(
    [0, 2500, 2501, 4000, 4001].map((v) => rate(v, lcp)),
    ['ok', 'ok', 'warn', 'warn', 'down'],
  )
  for (const v of [null, undefined, '', 'x', NaN]) assert.equal(rate(v, score), 'unknown')
})

test('worst: unknown never counts as good', () => {
  assert.equal(worst(['ok', 'unknown']), 'unknown')
  assert.equal(worst(['ok', 'down', 'warn']), 'down')
  assert.equal(worst([]), 'unknown')
})

test('scalePosition: right is good and the marker stays in the zone of its state', () => {
  for (const limit of [
    { good: 90, poor: 50 },
    { good: 2500, poor: 4000 },
    { good: 0.1, poor: 0.25 },
  ]) {
    for (const share of [0, 0.1, 0.5, 0.9, 1, 1.2, 2, 50]) {
      const v = limit.good * share
      const pos = scalePosition(v, limit)
      const zone = { down: [0, 33.4], warn: [33.3, 66.7], ok: [66.6, 100] }[rate(v, limit)]
      assert.ok(pos >= zone[0] && pos <= zone[1], `${v} at ${pos}`)
    }
  }
})

test('verdict: good only when every part is good', () => {
  assert.equal(seoResult(run()).state, 'ok')
  const slow = seoResult(run({}, { scores: { performance: 40, seo: 100, 'best-practices': 80 } }))
  assert.deepEqual([slow.state, slow.headline], ['down', 'seo.h.performance.down'])
  assert.equal(seoResult(run({}, { scores: { seo: 95 } })).headline, 'seo.h.okPart')
  assert.equal(seoResult(run({}, { scores: {} })).state, 'unknown')
  assert.equal(seoResult({ run_uuid: 'x' }).state, 'unknown')
})

test('a blocked page is red whatever the score says, unless the finding is hidden', () => {
  const blocked = seoResult(run(), [audit('unused-css-rules'), audit('is-crawlable')])
  assert.deepEqual([blocked.state, blocked.headline, blocked.items[0].id], ['down', 'seo.h.is-crawlable', 'is-crawlable'])
  assert.equal(blocked.parts.find((p) => p.key === 'seo').state, 'down')
  assert.equal(seoResult(run(), [audit('is-crawlable', { hidden: true })]).state, 'ok')
})

const X = 'https://x.example/'
const several = (pages) =>
  run({}, { pages: pages.map(([path, performance, more = {}]) => ({ url: X + path, scores: performance == null ? {} : { performance, seo: 100 }, ...more })) })

test('several pages: the light covers all of them, the values stay those of the start page', () => {
  const res = seoResult(
    several([
      ['a', 95],
      ['b', 40],
      ['c', 60],
    ]),
  )
  assert.deepEqual([res.state, res.headline, res.vars], ['down', 'seo.h.pages.down1', { n: 1, total: 4 }])
  assert.deepEqual(
    res.parts.map((p) => p.value),
    [95, 100, 96],
  )
  assert.deepEqual(
    pageStates(
      several([
        ['a', 95],
        ['b', 40],
        ['c', null, { error: true }],
        ['d', null],
      ]),
      [],
    )
      .sort(byNeed)
      .map((p) => [p.url.slice(X.length), p.state]),
    [
      ['c', 'down'],
      ['b', 'down'],
      ['d', 'unknown'],
      ['', 'ok'],
      ['a', 'ok'],
    ],
  )
  assert.equal(seoResult(several([['a', null]])).state, 'ok', 'a page left out for lack of time does not change the verdict')
})

test('several pages: the same cause is one item, and an imprint kept out of search is no alarm', () => {
  const found = [
    audit('unused-javascript', { id: 1, url: X, detail: 'x (save ~600ms)' }),
    audit('unused-javascript', { id: 2, url: X + 'a', detail: 'x (save ~900ms)' }),
    audit('is-crawlable', { id: 3, url: X + 'a' }),
  ]
  const res = seoResult(several([['a', 95]]), found)
  assert.deepEqual(
    res.items.map((i) => [i.id, i.state, i.ms, i.ids, i.pages.length]),
    [
      ['unused-javascript', 'warn', 900, [1, 2], 2],
      ['is-crawlable', 'warn', 0, [3], 1],
    ],
  )
  assert.deepEqual([res.state, res.headline], ['warn', 'seo.h.pages.warn1'])
  assert.equal(res.parts.find((p) => p.key === 'seo').state, 'ok')
})

test('an error on another page is not one of the start page', () => {
  const res = seoResult(several([['a', null, { error: true }]]), [
    { id: 1, severity: 'high', reference: 'error:HTTP_500', detail: 'x', name: 'x', url: X + 'a' },
  ])
  assert.deepEqual([res.state, res.pageError, res.headline, res.parts.length], ['down', false, 'seo.h.pages.down1', 3])
})

test('a page error is red and named as such', () => {
  const res = seoResult(run({}, { scores: {} }), [{ id: 1, severity: 'high', reference: 'error:ERRORED_DOCUMENT_REQUEST', detail: 'x', name: 'x' }])
  assert.deepEqual([res.state, res.headline], ['down', 'res.h.error'])
})

test('findings: sorted by effect; metrics are not repeated as findings', () => {
  const res = seoResult(run(), [
    audit('unused-javascript'),
    audit('meta-description'),
    audit('interactive'),
    audit('made-up', { detail: 'Made up (save ~900ms)' }),
  ])
  assert.deepEqual(
    res.items.map((i) => [i.id, i.state]),
    [
      ['made-up', 'warn'],
      ['meta-description', 'warn'],
      ['unused-javascript', 'info'],
    ],
  )
})

test('general speed advice is only a note while the page is fast', () => {
  const state = (performance, over) =>
    seoResult(run({}, { scores: { performance }, pages: [{ url: 'https://x.example/b', scores: { performance: 40 } }] }), [
      audit('document-latency-insight', over),
    ]).items[0].state
  assert.deepEqual([state(100), state(89)], ['info', 'warn'])
  assert.equal(state(100, { detail: 'Latency (save ~900ms)' }), 'warn', 'a noticeable saving still counts')
  assert.equal(state(100, { url: 'https://x.example/b' }), 'warn', 'the page it was found on decides')
})

test('own limits (budgets) stay apart from the light of the value', () => {
  const res = seoResult(run(), [{ id: 1, severity: 'medium', reference: 'score:performance', detail: 'x', name: 'x' }])
  assert.equal(res.items[0].kind, 'limit')
  assert.equal(res.state, 'ok')
})

test('desktop uses the stricter limits', () => {
  const lcp = (form_factor) => seoResult(run({}, { form_factor })).metrics.find((m) => m.key === 'lcp_ms').state
  assert.deepEqual([lcp('mobile'), lcp('desktop')], ['ok', 'warn'])
})

test('parseDetail: savings and places, old findings without places work', () => {
  assert.deepEqual(parseDetail('Big (save ~1200ms, ~220KB)\nAt: /a.png\nAt: /b.png'), { ms: 1200, kb: 220, places: ['/a.png', '/b.png'] })
  assert.deepEqual(parseDetail('Big (save ~5KB)'), { ms: 0, kb: 5, places: [] })
  assert.deepEqual(parseDetail(null), { ms: 0, kb: 0, places: [] })
})

test('a finding id from the outside never reaches the prototype', () => {
  assert.equal(describeFinding(audit('constructor')).audit, null)
})

test('history: same address and device only, older than the shown run', () => {
  const rows = [
    run(),
    run({ run_uuid: 'b', created_at: '2026-12-20T08:00:00Z' }),
    run({ run_uuid: 'c', target: 'https://y.example/' }),
    run({ run_uuid: 'd', created_at: '2026-12-19T08:00:00Z' }, { form_factor: 'desktop' }),
    run({ run_uuid: 'e', created_at: '2026-12-25T08:00:00Z' }),
  ]
  assert.deepEqual(
    comparableRuns(rows, rows[0]).map((r) => r.run_uuid),
    ['a', 'b'],
  )
})

test('texts: every audit is complete, every verdict exists', () => {
  for (const [id, a] of Object.entries(AUDITS)) {
    for (const part of ['title', 'why', 'todo']) assert.ok(DICT[`audit.${id}.${part}`], `${id} ${part}`)
    assert.ok(DICT['res.who.' + a.who], `${id} who`)
    if (a.blocks) assert.ok(DICT['seo.h.' + id], `${id} verdict`)
  }
  for (const p of ['performance', 'seo', 'best-practices']) for (const s of ['warn', 'down']) assert.ok(DICT[`seo.h.${p}.${s}`])
  for (const s of ['warn', 'warn1', 'down', 'down1']) assert.ok(DICT['seo.h.pages.' + s])
})
