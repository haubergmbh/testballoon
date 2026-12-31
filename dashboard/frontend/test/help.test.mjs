import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const de = JSON.parse(read('../../../locales/de/help.json'))
const en = JSON.parse(read('../../../locales/en/help.json'))
const dir = '../src/components/'
const source = readdirSync(new URL(dir, import.meta.url))
  .map((f) => read(dir + f))
  .join('\n')

test('help texts are short, plain and there in both languages', () => {
  assert.deepEqual(Object.keys(de), Object.keys(en))
  for (const texts of [de, en]) {
    for (const [key, text] of Object.entries(texts)) assert.ok(text.trim() && text.length <= 300 && !/[<>]/.test(text), key)
  }
})

test('every help text named in a component exists', () => {
  const named = [...source.matchAll(/t\('(help\.[\w.]+\w)'/g)].map((m) => m[1])
  assert.ok(named.length > 10)
  assert.deepEqual(
    named.filter((key) => !(key in en)),
    [],
  )
})

// A field has a question mark. Fields without one speak for themselves or have their group explained.
test('a new field label comes with its help', () => {
  const plain = [...source.matchAll(/<label className="form-label[^>]*htmlFor=(?:"([\w-]+)"|\{([^}]+)\})/g)].map((m) => m[1] || m[2])
  assert.deepEqual(plain.sort(), ["'lh-min-' + k", 'id', 'id', "id + '-url'", 'load-place'])
})
