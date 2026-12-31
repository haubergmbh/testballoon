import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DICT } from '../src/i18n.js'
import { LANGS, installed, localeFor } from '../src/langs.js'
import { explain, fromPacks, inLanguage, optionalText, textOf } from '../src/texts.js'

const root = new URL('../src/', import.meta.url)
const locales = new URL('../../../locales/', import.meta.url)
const langs = readdirSync(locales, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
const read = (lang, file) => JSON.parse(readFileSync(new URL(`${lang}/${file}`, locales), 'utf8'))
const files = (lang) =>
  readdirSync(new URL(`${lang}/`, locales))
    .filter((f) => f !== 'pack.json')
    .sort()
const FULL = ['de', 'en'] // languages we ship complete; another one may leave texts out and shows them in English
const placeholders = (text) => [...new Set(text.match(/\{\w+\}/g) || [])].sort()

test('language files become entries per key', () => {
  assert.deepEqual(fromPacks({ de: { a: 'x', b: 'y' }, en: { a: 'z' } }), { a: { de: 'x', en: 'z' }, b: { de: 'y' } })
})

test('a missing text is English, a text missing everywhere shows its key', () => {
  const dict = { a: { de: 'x', en: 'z' }, b: { en: 'y' } }
  assert.deepEqual(
    ['a', 'b', 'c', 'toString'].map((k) => textOf(dict, 'de', k)),
    ['x', 'y', '[[c]]', '[[toString]]'],
  )
  const t = (key) => textOf(dict, 'de', key)
  assert.deepEqual([optionalText(t, 'a', 'other'), optionalText(t, 'c', 'other'), optionalText(t, 'c')], ['x', 'other', ''])
})

test('language files: known groups and keys, plain text, same placeholders', () => {
  for (const lang of langs) {
    assert.deepEqual(
      files(lang).filter((f) => !files('en').includes(f)),
      [],
      lang,
    )
    if (FULL.includes(lang)) assert.deepEqual(files(lang), files('en'), lang)
    for (const file of files(lang)) {
      const texts = read(lang, file)
      const en = read('en', file)
      assert.deepEqual(
        Object.keys(texts).filter((key) => !(key in en)),
        [],
        `${lang}/${file}`,
      )
      if (FULL.includes(lang)) assert.deepEqual(Object.keys(texts).sort(), Object.keys(en).sort(), `${lang}/${file}`)
      for (const [key, text] of Object.entries(texts)) {
        assert.ok(key.startsWith(file.replace('.json', '.')), `${key} belongs into another group than ${file}`)
        assert.ok(typeof text === 'string' && text.trim(), `${lang} ${key} is empty`)
        assert.ok(!/<\/|<(a|b|br|i|em|strong|span|div|p)[ >/]/i.test(text), `${lang} ${key} contains HTML`)
        assert.deepEqual(placeholders(text), placeholders(en[key]), `${lang} ${key}`)
        assert.equal(DICT[key]?.[lang], text, `${lang} ${key}`)
      }
    }
  }
})

test('language files: no key is defined twice and none also in a .js file', () => {
  const packed = files('en').flatMap((file) => Object.keys(read('en', file)))
  assert.equal(new Set(packed).size, packed.length)
  const js = readdirSync(root, { recursive: true })
    .filter((f) => /\.jsx?$/.test(f))
    .map((f) => readFileSync(new URL(f, root), 'utf8'))
    .join('\n')
  const inCode = new Set([...js.matchAll(/^\s*'([\w.-]+)': *\{ *de:/gm)].map((m) => m[1]))
  assert.deepEqual(
    packed.filter((key) => inCode.has(key)),
    [],
  )
})

test('every text of the saved tests is used', () => {
  const src = readFileSync(new URL('components/SavedTests.jsx', root), 'utf8')
  const used = new Set([...src.matchAll(/'(lib\.[A-Za-z]+)'/g)].map((m) => m[1]))
  assert.deepEqual([...used].sort(), Object.keys(read('en', 'lib.json')).sort())
})

test('every text the components name exists', () => {
  const src = readdirSync(root, { recursive: true })
    .filter((f) => /\.jsx?$/.test(f))
    .map((f) => readFileSync(new URL(f, root), 'utf8'))
    .join('\n')
  const missing = [...src.matchAll(/\bt\('([\w.-]+)'(?!\s*\+)/g)].map((m) => m[1]).filter((k) => !DICT[k])
  assert.deepEqual([...new Set(missing)], [])
})

test('the languages come from the packs', () => {
  assert.deepEqual(
    LANGS.map((l) => l.code),
    langs,
  )
  for (const l of LANGS) assert.ok(l.name && l.english && new Intl.NumberFormat(l.locale), l.code)
  assert.deepEqual([installed(['fr', 'de-AT']), installed(['de_du', 'en']), installed(['xx', '', null])], ['de', 'de', ''])
  assert.deepEqual([localeFor('de'), localeFor('xx')], ['de-DE', 'en-GB'])
})

test('labels of plugins and texts of findings', () => {
  assert.deepEqual([inLanguage({ de: 'x', en: 'y' }, 'de'), inLanguage({ en: 'y' }, 'de'), inLanguage(undefined, 'de')], ['x', 'y', ''])
  assert.deepEqual(
    explain((key) => key, 'audit.canonical'),
    ['audit.canonical.title', 'audit.canonical.why', 'audit.canonical.todo'],
  )
})
