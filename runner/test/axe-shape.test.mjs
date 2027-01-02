// Schema-guard tests for the accessibility runner's shape helpers. No browser — pure logic, so
// it runs in the lightweight CI gate (node --test) alongside the build. Proves the guard that decides
// schema_ok actually trips on an axe-core format change instead of degrading to a silent green.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { axeShapeOk, axeVersion, normaliseViolations, pageErrorFinding, IMPACT, wcagRef } from '../lib/axe-shape.mjs'

const wellFormed = {
  testEngine: { version: '4.9.1' },
  violations: [
    {
      id: 'image-alt',
      impact: 'serious',
      help: 'Images must have alternate text',
      description: 'Ensures <img> elements have alternate text',
      tags: ['wcag2a', 'wcag111'],
      nodes: [{ target: ['img'] }],
    },
  ],
}

test('axeShapeOk: a results object with a violations array is schema-valid', () => {
  assert.equal(axeShapeOk(wellFormed), true)
  assert.equal(axeShapeOk({ violations: [] }), true) // zero violations is still a valid shape
})

test('axeShapeOk: missing / renamed violations array trips the guard', () => {
  // The exact drift this guards against — axe renames `violations` → the parser must NOT read it as clean.
  assert.equal(axeShapeOk({ testEngine: { version: '5.0.0' } }), false)
  assert.equal(axeShapeOk({ violations: 'nope' }), false)
  assert.equal(axeShapeOk(null), false)
  assert.equal(axeShapeOk({}), false)
})

test('axeVersion: reads testEngine.version, null when the field is gone', () => {
  assert.equal(axeVersion(wellFormed), '4.9.1')
  assert.equal(axeVersion({ violations: [] }), null)
  assert.equal(axeVersion({ testEngine: {} }), null)
})

test('normaliseViolations: maps axe impact → our severity scale and carries the WCAG ref', () => {
  const [f] = normaliseViolations(wellFormed, 'http://t/')
  assert.equal(f.tool, 'axe')
  assert.equal(f.severity, IMPACT.serious) // serious → high
  assert.equal(f.url, 'http://t/')
  assert.ok(f.reference.includes('wcag111'))
  assert.ok(f.detail.includes('1 element(s)'))
})

test('normaliseViolations: unknown impact falls back to info; empty/absent → []', () => {
  const [f] = normaliseViolations({ violations: [{ id: 'x', impact: 'bogus', nodes: [] }] }, 'u')
  assert.equal(f.severity, 'info')
  assert.deepEqual(normaliseViolations({ violations: [] }, 'u'), [])
  assert.deepEqual(normaliseViolations({}, 'u'), [])
})

test('wcagRef: prefers wcag tags, falls back to the first few raw tags', () => {
  assert.equal(wcagRef(['cat.text', 'wcag2aa', 'wcag143']), 'wcag2aa, wcag143')
  assert.equal(wcagRef(['best-practice', 'review-item']), 'best-practice, review-item')
  assert.equal(wcagRef([]), '')
})

test('pageErrorFinding: an error status on the target becomes a finding', () => {
  assert.equal(pageErrorFinding(200, 'u'), null)
  assert.equal(pageErrorFinding(undefined, 'u'), null)
  assert.equal(pageErrorFinding(401, 'u').reference, 'error:HTTP_401')
})

test('the dashboard links every WCAG criterion axe checks', () => {
  const axe = createRequire(import.meta.url)('axe-core')
  const source = readFileSync(new URL('../../dashboard/frontend/src/references.js', import.meta.url), 'utf8')
  const tags = new Set(axe.getRules().flatMap((r) => r.tags.filter((t) => /^wcag\d{3,4}$/.test(t))))
  for (const t of tags) assert.ok(source.includes(`'${t[4]}.${t[5]}.${t.slice(6)}': '`), t)
})
