import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSpecFile, SPEC_MAX_BYTES } from '../src/specfile.js'

const CODE = "import { test } from '@playwright/test'\ntest('x', async ({ page }) => {})\n"

test('spec.ts file is taken as code, name without extension', () => {
  assert.deepEqual(parseSpecFile('login.spec.ts', CODE), { name: 'login', spec: CODE })
  assert.deepEqual(parseSpecFile('flow.js', CODE), { name: 'flow', spec: CODE })
})

test('json bundle keeps its name and spec', () => {
  const r = parseSpecFile('b.json', JSON.stringify({ name: 'Checkout', spec: CODE }))
  assert.deepEqual(r, { name: 'Checkout', spec: CODE })
})

test('errors: bad json, missing spec, wrong type, empty, too large', () => {
  assert.equal(parseSpecFile('b.json', '{').error, 'bad_json')
  assert.equal(parseSpecFile('b.json', '{"name":"x"}').error, 'no_spec')
  assert.equal(parseSpecFile('evil.sh', CODE).error, 'bad_type')
  assert.equal(parseSpecFile('a.spec.ts', '   ').error, 'no_spec')
  assert.equal(parseSpecFile('a.spec.ts', 'x'.repeat(SPEC_MAX_BYTES + 1)).error, 'too_large')
})
