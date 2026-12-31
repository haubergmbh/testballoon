import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { fixedTexts, scan } from '../scripts/fixed-texts.mjs'

test('no text is fixed in the code, all come from the language pack', () => {
  const found = scan(fileURLToPath(new URL('../src', import.meta.url)))
  assert.deepEqual(found, [])
})

test('the check finds texts in every place people read, and nothing else', () => {
  const texts = (code) => fixedTexts(code).map((x) => x.text)
  assert.deepEqual(texts("const a = <p title=\"Close it\">Hello {ok ? 'yes' : t('no')}</p>"), ['yes', 'Close it', 'Hello'])
  assert.deepEqual(texts("const a = { label: 'Overview', key: 'Other' }; const b = { x: { de: 'Hallo', en: 'Hello' } }"), ['Overview', '{ de: … }'])
  assert.deepEqual(texts("const a = lang === 'de' ? 1 : 2"), ["compared with 'de'"])
  assert.deepEqual(
    texts("const a = <p title={t('x.y')} className=\"big red\" placeholder=\"https://a.example\">{t('a')} · CSV {n} ms</p>; const c = { label: 'suite' }"),
    [],
  )
})
