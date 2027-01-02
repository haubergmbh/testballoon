import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ownWords } from '../src/ownfindings.js'

const de = JSON.parse(readFileSync(new URL('../../../locales/de/find.json', import.meta.url), 'utf8'))
const t = (key, values = {}) => de[key].replace(/\{(\w+)\}/g, (_, k) => values[k])

test('findings of the runner about pages are translated, those of tools are not', () => {
  const words = (name, detail = '') => Object.values(ownWords({ name, detail }, t))
  assert.deepEqual(words('Page answers with 500', 'Linked from https://x/a'), ['Seite antwortet mit 500', 'Verlinkt auf https://x/a'])
  assert.deepEqual(words('Page does not open'), ['Seite lässt sich nicht öffnen', ''])
  assert.deepEqual(words('Page answers with 500 errors', 'Linked from two pages'), ['Page answers with 500 errors', 'Linked from two pages'])
})
