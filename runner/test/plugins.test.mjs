import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startPlugins } from '../src/plugins.mjs'

const log = () => {}

test('no plugin dir = OS, nothing started', async () => {
  assert.deepEqual(await startPlugins({ dir: join(tmpdir(), 'tb-no-such-dir'), log, token: 't' }), [])
})

test('plugins start in name order and receive the token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tb-plugins-'))
  for (const n of ['b', 'a']) {
    mkdirSync(join(dir, n))
    writeFileSync(join(dir, n, 'service.mjs'), `export async function start({ token }) { globalThis.tbSeen = (globalThis.tbSeen || '') + '${n}' + token }`)
  }
  mkdirSync(join(dir, 'empty'))
  assert.deepEqual(await startPlugins({ dir, log, token: '!' }), ['a', 'b'])
  assert.equal(globalThis.tbSeen, 'a!b!')
})

test('a plugin without start() or a failing start stops the runner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tb-plugins-'))
  mkdirSync(join(dir, 'x'))
  writeFileSync(join(dir, 'x', 'service.mjs'), 'export const nothing = 1')
  await assert.rejects(startPlugins({ dir, log, token: 't' }), /start\(\) missing/)
  const dir2 = mkdtempSync(join(tmpdir(), 'tb-plugins-'))
  mkdirSync(join(dir2, 'y'))
  writeFileSync(join(dir2, 'y', 'service.mjs'), 'export async function start() { throw new Error("boom") }')
  await assert.rejects(startPlugins({ dir: dir2, log, token: 't' }), /boom/)
})
