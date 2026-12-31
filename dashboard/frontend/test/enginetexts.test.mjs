import test from 'node:test'
import assert from 'node:assert/strict'
import { engineResult } from '../src/enginetexts.js'
import { DICT } from '../src/i18n.js'
import { textOf } from '../src/texts.js'

test('engine: every result of a save or a test has a text, anything else reads as failed', () => {
  const t = (key) => textOf(DICT, 'en', key)
  for (const code of ['ok', 'refused', 'unreachable', 'not_supported', 'bad_url', 'bad_token', 'token_needed', 'no_key']) {
    assert.equal(engineResult(t, code), t('engine.result.' + code))
  }
  for (const code of ['', 'HTTP 502', 'toString']) assert.equal(engineResult(t, code), t('engine.result.failed'))
})
