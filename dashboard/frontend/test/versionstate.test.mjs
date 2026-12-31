import test from 'node:test'
import assert from 'node:assert/strict'
import { byUrgency, namesOf, verdictOf, verdictText, versionText, pairingState } from '../src/versionstate.js'
import { DICT } from '../src/i18n.js'

const site = (more) => ({ state: 'ok', problem: '', checked_at: 5, core: { updates: [] }, plugins: [], ...more })

test('verdict: a missing or old report outweighs the versions, an old comparison does not', () => {
  assert.deepEqual(verdictOf(site({})), { state: 'ok', key: 'ok', n: 0 })
  assert.deepEqual(verdictOf(site({ state: 'warn', plugins: [{ updates: [1] }, { updates: [] }] })), { state: 'warn', key: 'warn', n: 1 })
  assert.equal(verdictOf(site({ state: 'down', problem: 'failed', core: { updates: [1, 2] } })).key, 'down')
  assert.equal(verdictOf(site({ state: 'unknown', problem: 'stale' })).key, 'stale')
  for (const problem of ['waiting', 'failed', 'off']) assert.equal(verdictOf(site({ state: 'unknown', problem, checked_at: null, core: null })).key, problem)
})

test('WordPress has its own names and own texts', () => {
  assert.equal(namesOf('wordpress', (key) => DICT[key].de).shop, 'WordPress-Verzeichnis')
  assert.equal(namesOf(undefined, (key) => key).app, 'Moodle')
  const wp = (updates) => site({ app: 'wordpress', core: { updates } })
  assert.equal(verdictText(wp([]), 'off'), 'ver.t.off')
  assert.equal(verdictText(wp([{ kind: 'branch' }]), 'down'), 'ver.t.insecure')
  assert.equal(verdictText(wp([{ kind: 'fix' }]), 'down'), 'ver.t.down')
  for (const key of ['ver.t.off', 'ver.t.insecure', 'ver.plugins.wordpress']) assert.ok(DICT[key], key)
})

test('order and texts', () => {
  assert.deepEqual(
    byUrgency(
      [
        ['a', 'ok'],
        ['c', 'warn'],
        ['b', 'unknown'],
        ['b2', 'warn'],
      ].map(([name, state]) => ({ name, state })),
    ).map((p) => p.name),
    ['b2', 'c', 'b', 'a'],
  )
  assert.equal(versionText({ release: '5.1', version: '2026' }), '5.1 (2026)')
  assert.equal(versionText({ release: '', version: '2026' }), '2026')
  for (const key of ['ok', 'warn', 'down', 'off', 'stale', 'waiting', 'failed']) assert.ok(DICT['ver.v.' + key] && DICT['ver.t.' + key], key)
})

test('a pairing: not confirmed, working, silent, or with a plugin that never asks', () => {
  const now = 1000000
  assert.equal(pairingState({ since: null, synced: null }, now), 'unknown')
  assert.equal(pairingState({ since: 1, synced: now - 3600 }, now), 'ok')
  assert.equal(pairingState({ since: 1, synced: now - 3 * 86400 }, now), 'down')
  assert.equal(pairingState({ since: 1, synced: null }, now), 'ok')
})
