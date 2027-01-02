import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accessLink, betaLink, landingUrl, privacyUrl } from '../src/links.js'

test('landingUrl follows the language, English is the fallback', () => {
  assert.equal(landingUrl('de'), 'https://www.testballoon.com/de-de/')
  assert.equal(landingUrl('en'), 'https://www.testballoon.com/en-us/')
  assert.equal(landingUrl('fr'), 'https://www.testballoon.com/en-us/')
})

test('privacyUrl passes any language on', () => {
  assert.equal(privacyUrl('https://app.example.com', 'fr'), 'https://app.example.com/privacy?lang=fr')
})

test('accessLink is the start page of the account and names only the language', () => {
  assert.equal(accessLink('de'), 'https://app.testballoon.com/my/?lang=de')
})

test('betaLink is the registration and names only the language', () => {
  assert.equal(betaLink('de'), 'https://app.testballoon.com/login/signup.php?lang=de')
})
