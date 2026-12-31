import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseOnceInput, runOnce } from '../src/once.mjs'

const W = 'w'.repeat(40)
const doc = (over = {}) =>
  JSON.stringify({
    job: { kind: 'basecheck', run_uuid: 'r-1', target_url: 'https://shop.example.com/', params: {} },
    write_token: W,
    ingest_url: 'https://shop.my.example/sqa-ingest',
    ...over,
  })

test('once: input is checked', () => {
  assert.equal(parseOnceInput(doc()).writeToken, W)
  assert.equal(parseOnceInput(doc()).job.uuid, 'r-1')
  for (const bad of [
    doc({ write_token: 'short' }),
    doc({ ingest_url: 'http://x/' }),
    doc({ ingest_url: 'nope' }),
    doc({ job: { kind: 'qa' } }),
    '{',
    'x'.repeat(3 * 1024 * 1024),
  ]) {
    assert.throws(() => parseOnceInput(bad))
  }
})

test('once: runs, uploads with the write token, cleans up', async () => {
  const seen = {}
  let cleaned = false
  const status = await runOnce(doc(), {
    memMb: 512,
    log: () => {},
    run: async (job, opts) => {
      seen.job = job
      seen.hb = await opts.heartbeat(job.uuid)
      return {
        code: '',
        result: { contract: {}, screenshots: [], traces: [] },
        cleanup: () => {
          cleaned = true
        },
      }
    },
    sinkFactory: ({ url }) => ({
      upload: async (job, token) => {
        seen.url = url
        seen.token = token
      },
    }),
  })
  assert.equal(status, 'done')
  assert.equal(seen.token, W)
  assert.equal(seen.url, 'https://shop.my.example/sqa-ingest')
  assert.deepEqual(seen.hb, { cancel: false })
  assert.ok(cleaned)
})

test('once: module and upload failures and bad input are status codes', async () => {
  const ok = { contract: {}, screenshots: [], traces: [] }
  assert.equal(await runOnce('{}', { memMb: 512, log: () => {} }), 'bad_input')
  assert.equal(await runOnce(doc(), { memMb: 512, log: () => {}, run: async () => ({ code: 'timeout', result: null, cleanup: () => {} }) }), 'timeout')
  assert.equal(
    await runOnce(doc(), {
      memMb: 512,
      log: () => {},
      run: async () => ({ code: '', result: ok, cleanup: () => {} }),
      sinkFactory: () => ({
        upload: async () => {
          throw new Error('503')
        },
      }),
    }),
    'upload_failed',
  )
})

test('once: a stopped run uploads what it has and stays stopped', async () => {
  let uploads = 0
  const once = (
    result,
    upload = async () => {
      uploads += 1
    },
  ) => runOnce(doc(), { memMb: 512, log: () => {}, run: async () => ({ code: 'cancelled', result, cleanup: () => {} }), sinkFactory: () => ({ upload }) })
  assert.equal(await once({ contract: {}, screenshots: [], traces: [] }), 'cancelled')
  assert.equal(await once(null), 'cancelled')
  assert.equal(
    await once({}, async () => {
      throw new Error('503')
    }),
    'cancelled',
  )
  assert.equal(uploads, 1)
})
