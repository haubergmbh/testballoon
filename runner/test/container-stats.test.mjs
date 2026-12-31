import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { containerStats } from '../lib/container-stats.mjs'

test('container stats: cgroup v2 values, at most every 15 s', () => {
  const root = mkdtempSync(join(tmpdir(), 'cg-'))
  const put = (name, text) => writeFileSync(join(root, name), text)
  put('cpu.stat', 'usage_usec 1000000\nuser_usec 5\n')
  put('cpu.max', '200000 100000\n')
  put('memory.current', '1000\n')
  put('memory.stat', 'anon 1\ninactive_file 300\n')
  put('memory.max', '4000\n')
  let t = 0
  const stats = containerStats({ root, version: 'v1', now: () => t })
  t = 20_000
  put('cpu.stat', 'usage_usec 11000000\n')
  assert.deepEqual(stats(), { uptime_s: 20, version: 'v1', cpu_pct: 50, cpu_limit: 2, mem_used: 700, mem_limit: 4000 })
  t = 30_000
  assert.equal(stats(), undefined)
  t = 40_000
  assert.equal(stats().cpu_pct, 0)
})

test('container stats: missing files and "max" leave the values out', () => {
  const root = mkdtempSync(join(tmpdir(), 'cg-'))
  writeFileSync(join(root, 'memory.max'), 'max\n')
  writeFileSync(join(root, 'cpu.max'), 'max 100000\n')
  assert.deepEqual(containerStats({ root, version: '' })(), { uptime_s: 0 })
})
