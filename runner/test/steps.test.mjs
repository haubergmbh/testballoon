import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanStep, safePage, stepWriter } from '../lib/steps.mjs'
import StepReporter from '../lib/step-reporter.mjs'
import { ingestSink } from '../src/sink-ingest.mjs'
import { stepReader } from '../src/jobs.mjs'

const U = 'https://app.example.com'

test('pages: only the path and harmless numbers leave the runner', () => {
  for (const [url, shown] of [
    ['/', '/'],
    ['/course/view.php?id=5', '/course/view.php?id=5'],
    ['/a?id=5&token=abc', '/a?id=5&…'],
    ['/a?id=abc', '/a?…'],
    ['/login/forgot_password.php?token=Zx81', '/login/forgot_password.php?…'],
    ['/wp-login.php?action=rp&key=a1&login=eva', '/wp-login.php?…'],
    ['/reset/3f9a1c77e0b24d5e8f61', '/reset/…'],
    ['/i/123e4567-e89b-12d3-a456-426614174000/x', '/i/…/x'],
    ['/m/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc-def', '/m/…'],
    ['/blog/2026/12/my-long-article-about-the-year-2026', '/blog/2026/12/my-long-article-about-the-year-2026'],
  ])
    assert.equal(safePage(U + url), shown)
  assert.equal(safePage('no address'), '')
  assert.ok(safePage(`${U}/${'a-'.repeat(900)}`).length <= 300)
})

test('steps: passwords, tokens and links are removed from every text', () => {
  const identity = { password: 'geheim', identities: [{ label: 'student', otl_token: 'one-time' }, { password: 'zweites' }] }
  const clean = cleanStep(
    { step: 'test', title: `geheim zweites one-time ${U}/x?key=1 /y?code=77 AbCdEfGh12345678xyz`, role: 'student', i: 1, of: 2, extra: 'x' },
    identity,
  )
  assert.deepEqual(clean, { step: 'test', title: '*** *** *** /x?… /y?code=… …', role: 'student', i: 1, of: 2 })
  for (const bad of [null, {}, { step: 5 }, []]) assert.equal(cleanStep(bad), null)
})

test('steps: written, read once, numbered', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'steps-')), 'live.ndjson')
  stepWriter(file)('page', { page: `${U}/a`, i: 1, of: 2 })
  stepWriter('/nowhere/live.ndjson')('page') // never fails a test
  const lines = [readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse), [{ step: 'late' }, { t: 1 }]]
  const steps = stepReader(() => lines.shift() || [], null)
  assert.deepEqual(steps.read(), [{ n: 1, step: 'page', page: '/a', i: 1, of: 2 }])
  assert.deepEqual(steps.read(), [{ n: 2, step: 'late' }])
  assert.deepEqual(steps.number({ step: 'upload' }), [{ n: 3, step: 'upload' }])
})

test('playwright reporter: start, failure and new attempt of each test', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'steps-')), 'live.ndjson')
  const reporter = new StepReporter({ file })
  const of = (title, project) => ({ title, retries: 1, expectedStatus: 'passed', parent: { project: () => ({ name: project }) } })
  const [a, b] = [of('Kasse', 'desktop'), of(`reachable: ${U}/kurs`, 'iphone·trainer')]
  reporter.onBegin({}, { allTests: () => [a, b] })
  for (const [t, retry, status] of [
    [a, 0, 'failed'],
    [a, 1, 'timedOut'],
    [b, 0, 'passed'],
  ]) {
    reporter.onTestBegin(t, { retry })
    reporter.onTestEnd(t, { retry, status })
  }
  const seen = readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  assert.deepEqual(
    seen.map((s) => [s.step, s.i]),
    [
      ['test', 1],
      ['retry', undefined],
      ['test', 1],
      ['failed', undefined],
      ['page', 2],
    ],
  )
  assert.deepEqual(seen[4], { step: 'page', page: `${U}/kurs`, device: 'iphone', role: 'trainer', i: 2, of: 2 })
})

test('sink: an ingest without live log is asked once, a broken one again', async () => {
  let calls = 0
  const send = (status) =>
    ingestSink({
      url: 'http://i',
      fetchImpl: async () => {
        calls++
        return { status }
      },
    }).steps({ run_uuid: 'r' }, 'w')
  const old = send(403)
  await assert.rejects(old([]))
  await old([])
  assert.equal(calls, 1)
  const broken = send(500)
  await assert.rejects(broken([]))
  await assert.rejects(broken([]))
  assert.equal(calls, 3)
})
