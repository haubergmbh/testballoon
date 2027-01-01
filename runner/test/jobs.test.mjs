import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkedFile, childEnv, collect, LIMITS, mostSevere, previewAllowed } from '../src/jobs.mjs'

test('child env carries no token or other runner variables', () => {
  const env = childEnv({ PATH: '/bin', RUNNER_TOKEN: 'x', INGEST_URL: 'http://i', PLAYWRIGHT_BROWSERS_PATH: '/ms' }, '/w', 512)
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'LANG', 'NODE_OPTIONS', 'PATH', 'PLAYWRIGHT_BROWSERS_PATH', 'TMPDIR'])
  assert.equal(env.NODE_OPTIONS, '--max-old-space-size=512')
  assert.ok(!JSON.stringify(env).includes('RUNNER_TOKEN'))
})

test('result files must stay in out/, be regular files and fit the cap', () => {
  const out = mkdtempSync(join(tmpdir(), 'out-'))
  writeFileSync(join(out, 'a.png'), 'x')
  writeFileSync(join(tmpdir(), 'secret.txt'), 'x')
  symlinkSync(join(tmpdir(), 'secret.txt'), join(out, 'link.png'))
  mkdirSync(join(out, 'dir'))
  assert.ok(checkedFile(out, 'a.png', 10))
  assert.equal(checkedFile(out, 'a.png', 0), null)
  assert.equal(checkedFile(out, '../secret.txt', 10), null)
  assert.equal(checkedFile(out, '/etc/passwd', 10000), null)
  assert.equal(checkedFile(out, 'link.png', 10), null)
  assert.equal(checkedFile(out, 'dir', 10), null)
  const other = mkdtempSync(join(tmpdir(), 'other-'))
  mkdirSync(join(other, 'sub'))
  writeFileSync(join(other, 'sub', 'b.png'), 'x')
  symlinkSync(other, join(out, 'linked'))
  symlinkSync(join(other, 'sub'), join(out, 'dir', 'linked'))
  assert.equal(checkedFile(out, 'linked/sub/b.png', 10), null)
  assert.equal(checkedFile(out, 'dir/linked/b.png', 10), null)
  writeFileSync(join(out, 'dir', 'c.png'), 'x')
  assert.ok(checkedFile(out, 'dir/c.png', 10))
  assert.equal(checkedFile(out, '', 10), null)
})

test('collect caps findings and drops bad attachments', () => {
  const out = mkdtempSync(join(tmpdir(), 'out-'))
  writeFileSync(join(out, 's.png'), 'png')
  writeFileSync(
    join(out, 'result.json'),
    JSON.stringify({
      suite: 'x',
      passed: 1,
      findings: Array.from({ length: LIMITS.findings + 5 }, (_, i) => ({ name: `f${i}` })),
      _screenshots: [{ file: 's.png', page_url: 'https://a.example/' }, { file: '../../etc/passwd' }],
      _traces: [{ file: 'missing.zip', label: 't' }],
    }),
  )
  const r = collect(out)
  assert.equal(r.contract.findings.length, LIMITS.findings)
  assert.equal(r.contract._screenshots, undefined)
  assert.equal(r.screenshots.length, 1)
  assert.equal(r.traces.length, 0)
  assert.equal(r.contract.traces_too_large, undefined)
  writeFileSync(join(out, 'big.zip'), '')
  truncateSync(join(out, 'big.zip'), LIMITS.traceBytes + 1)
  writeFileSync(join(out, 'result.json'), JSON.stringify({ suite: 'custom', _traces: [{ file: 'big.zip' }, { file: 'missing.zip' }] }))
  const big = collect(out)
  assert.equal(big.traces.length, 0)
  assert.equal(big.contract.traces_too_large, 1)
  writeFileSync(join(out, 'result.json'), '[1]')
  assert.equal(collect(out), null)
  assert.equal(collect(mkdtempSync(join(tmpdir(), 'out-'))), null)
})

test('own runner: load tests above the preview limits are refused', () => {
  const ok = (threads, duration) => previewAllowed({ params: { threads, duration } })
  assert.ok(ok(100, 600))
  for (const [threads, duration] of [
    [101, 60],
    [5, 601],
    [0, 60],
    ['5', 60],
    [5, undefined],
    [1.5, 60],
  ])
    assert.ok(!ok(threads, duration))
  assert.ok(!previewAllowed({}))
})

test('process tree: descendants of a root, not its siblings', async () => {
  const { descendants, processTable } = await import('../src/jobs.mjs')
  const t = new Map([
    [10, 1],
    [11, 10],
    [12, 11],
    [13, 1],
    [14, 13],
  ])
  assert.deepEqual(descendants(t, 10).sort(), [11, 12])
  assert.ok(processTable().get(process.pid) === process.ppid)
})

test('too many findings: the most severe ones stay', () => {
  const f = (severity, name) => ({ severity, name })
  assert.deepEqual(
    mostSevere([f('low', 1), f('high', 2), f('', 3), f('critical', 4)], 2).map((x) => x.name),
    [4, 2],
  )
  assert.deepEqual(
    mostSevere([f('low', 1), f('high', 2)], 2).map((x) => x.name),
    [1, 2],
  )
})
