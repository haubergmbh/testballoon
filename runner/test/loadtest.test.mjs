import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { appendFileSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Cookies, drive, validate } from '../modules/loadtest.mjs'
import { Stats } from '../lib/load-stats.mjs'
import { liveReader, livePump } from '../src/jobs.mjs'
import { ingestSink } from '../src/sink-ingest.mjs'

const P = { threads: 3, rampup: 0, duration: 1, zone: 'nbg1', path: '/' }
const JOB = { target_url: 'https://shop.example.com/' }

// Plain HTTP target; the module itself only accepts https.
async function target(handler, fn) {
  const srv = http.createServer(handler)
  await new Promise((r) => {
    srv.listen(0, '127.0.0.1', r)
  })
  const requestImpl = (o, cb) => http.request({ ...o, protocol: 'http:', agent: undefined }, cb)
  try {
    return await fn(new URL(`http://127.0.0.1:${srv.address().port}`), requestImpl)
  } finally {
    srv.closeAllConnections()
    srv.close()
  }
}

test('parameters are checked', () => {
  assert.equal(validate(P, JOB), '')
  assert.notEqual(validate(P, { target_url: 'http://shop.example.com/' }), '')
  for (const bad of [
    { threads: 0 },
    { threads: 501 },
    { duration: 3601 },
    { zone: '../x' },
    { path: 'https://evil.example/' },
    { steps: [] },
    { steps: [{ m: 'TRACE', p: '/' }] },
    { steps: [{ m: 'GET', p: 'evil' }] },
  ]) {
    assert.notEqual(validate({ ...P, ...bad }, JOB), '', JSON.stringify(bad))
  }
})

test('counts answers, errors and codes; live values add up to the total', async () => {
  let n = 0
  await target(
    (req, res) => {
      n++
      setTimeout(() => {
        res.statusCode = n % 4 ? 200 : 503
        res.end('ok')
      }, 20)
    },
    async (origin, requestImpl) => {
      const live = []
      const out = await drive({ origin, params: P, emit: (s) => live.push(s), requestImpl, intervalMs: 200, pauseMs: 5 })
      assert.equal(
        live.reduce((n, s) => n + s.requests, 0),
        out.samples,
      )
      assert.equal(new Set(live.map((s) => s.t)).size, live.length)
      assert.ok(out.samples > 30, String(out.samples))
      assert.ok(out.errors > 0 && out.errors < out.samples)
      assert.equal(
        live.reduce((a, s) => a + s.requests, 0),
        out.samples,
      )
      assert.equal(
        Object.values(out.hist).reduce((a, b) => a + b, 0),
        out.samples,
      )
      assert.equal(out.codes['2xx'] + out.codes['5xx'], out.samples)
      assert.equal(Math.max(...live.map((s) => s.users)), 3)
      assert.ok(live.every((s) => s.requests === 0 || s.p95_ms >= 15))
      assert.ok(out.connect_ms !== null)
    },
  )
})

test('redirects stay on the target host, cookies are kept within a round', async () => {
  const seen = []
  await target(
    (req, res) => {
      seen.push([req.url, req.headers.cookie || ''])
      if (req.url === '/a') {
        res.writeHead(302, { location: '/b', 'set-cookie': 'sid=1; Path=/; HttpOnly' })
        res.end()
        return
      }
      if (req.url === '/b') {
        res.writeHead(302, { location: 'http://127.0.0.2:9/evil' })
        res.end()
        return
      }
      setTimeout(() => res.end('ok'), 50)
    },
    async (origin, requestImpl) => {
      const out = await drive({
        origin,
        params: {
          ...P,
          threads: 1,
          steps: [
            { m: 'GET', p: '/a' },
            { m: 'POST', p: '/c', b: 'x=1' },
          ],
        },
        emit: () => {},
        requestImpl,
        pauseMs: 5,
      })
      assert.equal(out.errors, 0)
      assert.deepEqual(seen.slice(0, 4), [
        ['/a', ''],
        ['/b', 'sid=1'],
        ['/c', 'sid=1'],
        ['/a', ''],
      ])
    },
  )
})

test('a fast target gets about one round per user and second', async () => {
  await target(
    (req, res) => res.end('ok'),
    async (origin, requestImpl) => {
      const out = await drive({ origin, params: { ...P, duration: 2 }, emit: () => {}, requestImpl })
      assert.ok(out.samples >= 3 && out.samples <= 6, String(out.samples))
    },
  )
})

test('a dead target is all errors, without a busy loop', async () => {
  const out = await drive({
    origin: new URL('http://127.0.0.1:9'),
    params: P,
    emit: () => {},
    requestImpl: (o, cb) => http.request({ ...o, protocol: 'http:', agent: undefined }, cb),
  })
  assert.equal(out.errors, out.samples)
  assert.ok(out.samples >= 3 && out.samples <= 15, String(out.samples))
  assert.equal(out.codes.none, out.samples)
})

test('percentiles are within 5 percent', () => {
  const s = new Stats()
  for (let i = 1; i <= 1000; i++) s.add(i, true, 0, '2xx')
  assert.ok(Math.abs(s.percentile(0.95) - 950) <= 48)
  assert.equal(new Stats().percentile(0.95), null)
  assert.equal(new Cookies().header(), '')
})

test('live values: only complete lines of a regular file, retried after a failed post', async () => {
  const out = mkdtempSync(join(tmpdir(), 'live-'))
  const read = liveReader(out)
  assert.deepEqual(read(), [])
  writeFileSync(join(out, 'live.ndjson'), '{"t":1}\n[1]\nnope\n{"t":2')
  assert.deepEqual(read(), [{ t: 1 }])
  appendFileSync(join(out, 'live.ndjson'), '}\n')
  const posts = []
  let fail = true
  const pump = livePump(
    read,
    async (b) => {
      if (fail) throw new Error('503')
      posts.push(b)
    },
    () => {},
  )
  await pump.tick()
  fail = false
  await pump.finish()
  assert.deepEqual(posts, [[{ t: 2 }]])
  const other = mkdtempSync(join(tmpdir(), 'live-'))
  symlinkSync('/etc/passwd', join(other, 'live.ndjson'))
  assert.deepEqual(liveReader(other)(), [])
})

test('live values go to the ingest with the write token of the run', async () => {
  const calls = []
  const sink = ingestSink({
    url: 'https://b.example/sqa-ingest',
    fetchImpl: async (u, o) => {
      calls.push([u, o])
      return { status: 201 }
    },
  })
  await sink.live({ run_uuid: 'r1', params: { zone: 'ash' } }, 'tok', [{ t: 2 }])
  assert.equal(calls[0][0], 'https://b.example/sqa-ingest/live')
  assert.equal(calls[0][1].headers.Authorization, 'Bearer tok')
  assert.deepEqual(JSON.parse(calls[0][1].body), { run_uuid: 'r1', zone: 'ash', samples: [{ t: 2 }] })
})
