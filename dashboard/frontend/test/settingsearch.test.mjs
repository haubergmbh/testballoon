import assert from 'node:assert/strict'
import test from 'node:test'
import { DICT } from '../src/i18n.js'
import { cardWords, matches } from '../src/settingsearch.js'

const CARDS = Object.keys(DICT)
  .filter((key) => key.startsWith('words.'))
  .map((key) => key.slice(6))
const found = (query) => CARDS.filter((k) => matches(query, cardWords(k)))

test('every spelling of e-mail finds the same cards, also while typing', () => {
  for (const q of ['mail', 'Mail', 'email', 'eMail', 'E-Mail', 'e-mai', 'emai']) assert.deepEqual(found(q), ['registration', 'notices'], q)
  assert.deepEqual(found('mailserver'), ['notices'])
})

test('case, umlauts and signs do not matter; both languages; every word has to match', () => {
  assert.deepEqual(found('VERSCHLUSSELUNG'), ['notices'])
  assert.deepEqual(found('encryption'), ['notices'])
  assert.deepEqual(found('time zone'), ['timezone'])
  assert.deepEqual(found('smtp moodle'), [])
})

test('an empty search shows everything', () => {
  for (const q of ['', '  ', '-']) assert.equal(found(q).length, CARDS.length)
})
