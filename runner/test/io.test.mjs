import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dashboardSource } from '../src/source-dashboard.mjs'
import { ingestSink } from '../src/sink-ingest.mjs'

function fakeFetch(replies) {
  const calls = []
  const fn = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) })
    const [status, data] = replies.shift()
    return { status, json: async () => data }
  }
  return { fn, calls }
}

test('source: claim/heartbeat/finish use the bearer and the internal paths', async () => {
  const f = fakeFetch([
    [200, { job: { uuid: 'j' }, write_token: 'w', heartbeat_s: 20 }],
    [200, { job: null }],
    [200, { cancel: true }],
    [409, {}],
    [200, { ok: true }],
  ])
  const s = dashboardSource({ url: 'http://d:8091/', token: 't'.repeat(40), fetchImpl: f.fn, stats: () => ({ uptime_s: 5 }) })
  assert.deepEqual(await s.claim(), { job: { uuid: 'j' }, writeToken: 'w', heartbeatS: 20 })
  assert.equal(await s.claim(), null)
  assert.deepEqual(await s.heartbeat('j'), { cancel: true })
  assert.equal(await s.heartbeat('j'), null)
  assert.equal(await s.finish('j', false, 'timeout'), true)
  assert.equal(f.calls[0].url, 'http://d:8091/internal/runner/claim')
  assert.equal(f.calls[0].opts.headers.Authorization, `Bearer ${'t'.repeat(40)}`)
  assert.equal(f.calls[0].opts.redirect, 'error')
  assert.deepEqual(f.calls[0].body, { stats: { uptime_s: 5 } })
  assert.deepEqual(f.calls[2].body, { uuid: 'j', stats: { uptime_s: 5 } })
  assert.deepEqual(f.calls[4].body, { uuid: 'j', ok: false, error_code: 'timeout' })
})

test('source: a runner of its own names its kind in every call', async () => {
  const f = fakeFetch([
    [200, { job: null }],
    [200, {}],
    [200, {}],
  ])
  const s = dashboardSource({ url: 'http://d:8091', token: 't'.repeat(40), kind: 'other', fetchImpl: f.fn })
  await s.claim()
  await s.heartbeat('j')
  await s.finish('j', true)
  assert.deepEqual(
    f.calls.map((c) => c.body.kind),
    ['other', 'other', 'other'],
  )
})

test('sink: artifacts first, run row last, all with the write token and run_uuid', async () => {
  const d = mkdtempSync(join(tmpdir(), 'sink-'))
  writeFileSync(join(d, 's.png'), 'png')
  writeFileSync(join(d, 't.zip'), 'zip')
  const f = fakeFetch([
    [201, {}],
    [201, {}],
    [201, {}],
  ])
  const sink = ingestSink({ url: 'http://i:8080', fetchImpl: f.fn })
  await sink.upload({ run_uuid: 'r1', target_url: 'https://a.example/' }, 'wtok', {
    contract: { suite: 'x', passed: 1, run_uuid: 'forged' },
    screenshots: [{ path: join(d, 's.png'), page_url: 'p' }],
    traces: [{ path: join(d, 't.zip'), label: 'l' }],
  })
  assert.deepEqual(
    f.calls.map((c) => c.url),
    ['http://i:8080/screenshot', 'http://i:8080/trace', 'http://i:8080/ingest'],
  )
  assert.ok(f.calls.every((c) => c.opts.headers.Authorization === 'Bearer wtok' && c.body.run_uuid === 'r1'))
  assert.equal(f.calls[2].body.target, 'https://a.example/')
  const bad = ingestSink({ url: 'http://i:8080', fetchImpl: fakeFetch([[403, {}]]).fn })
  await assert.rejects(bad.upload({ run_uuid: 'r1' }, 'w', { contract: {}, screenshots: [], traces: [] }))
})
