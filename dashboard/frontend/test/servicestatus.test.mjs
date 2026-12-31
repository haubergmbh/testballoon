import test from 'node:test'
import assert from 'node:assert/strict'
import { fmtBytes, fmtDuration, share } from '../src/servicestatus.js'
import { DICT } from '../src/i18n.js'

const t = (lang) => (key) => DICT[key][lang]

test('bytes', () => {
  assert.equal(fmtBytes(0, 'en-GB'), '0 B')
  assert.equal(fmtBytes(50 * 1024 * 1024, 'en-GB'), '50 MB')
  assert.equal(fmtBytes(1.5 * 1024 ** 3, 'de-DE'), '1,5 GB')
})

test('duration: two units', () => {
  assert.equal(fmtDuration(20, t('en')), '< 1 min')
  assert.equal(fmtDuration(125, t('de')), '2 min')
  assert.equal(fmtDuration(3 * 3600 + 240, t('de')), '3 Std. 4 min')
  assert.equal(fmtDuration(2 * 86400 + 3600, t('en')), '2 d 1 h')
})

test('share of a limit', () => {
  assert.equal(share(50, 200), 25)
  assert.equal(share(300, 200), 100)
  assert.equal(share(5, undefined), null)
  assert.equal(share(undefined, 5), null)
})
