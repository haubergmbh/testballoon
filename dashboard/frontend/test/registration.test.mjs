import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { countries, registrationForm } from '../src/registration.js'
import { DICT } from '../src/i18n.js'

test('countries have names in both languages', () => {
  for (const lang of ['de', 'en']) {
    const list = countries(lang)
    assert.equal(list.length, 249)
    assert.ok(
      list.every((c) => c.name && c.name !== c.code),
      lang,
    )
  }
  assert.equal(countries('de').find((c) => c.code === 'DE').name, 'Deutschland')
})

test('the form keeps earlier details but never agrees by itself', () => {
  const form = registrationForm({ email: 'a@example.com', form: { firstname: 'Kim', usage: true }, usage: true })
  assert.equal(form.email, 'a@example.com')
  assert.equal(form.firstname, 'Kim')
  assert.equal(form.usage, false)
})

test('every kind of organisation has a name', () => {
  const lib = readFileSync(new URL('../../../db/registerlib.py', import.meta.url), 'utf8')
  const types = lib.match(/^ORG_TYPES = \((.*)\)$/m)[1].match(/\w+/g)
  for (const type of types) assert.ok(DICT['reg.org.' + type], type)
})
