import test from 'node:test'
import assert from 'node:assert/strict'
import { SECTION_KEYS, latestBySection } from '../src/sectionlights.js'

test('the newest visible run speaks for its section, grouped suites included', () => {
  const run = (id, suite, day, hidden = false) => ({ run_uuid: id, suite, created_at: `2026-12-${day}`, hidden })
  const got = latestBySection([
    run('a', 'smoke', 20),
    run('b', 'e2e', 22),
    run('c', 'security', 21),
    run('d', 'basecheck', 23, true),
    run('e', 'other', 25),
    run('', 'load', 25),
  ])
  assert.deepEqual(
    Object.entries(got).map(([k, r]) => [k, r.run_uuid]),
    [
      ['smoke', 'b'],
      ['security', 'c'],
    ],
  )
  assert.equal(Object.keys(SECTION_KEYS).length, 5)
})
