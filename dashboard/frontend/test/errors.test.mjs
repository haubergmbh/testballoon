import { test } from 'node:test'
import assert from 'node:assert/strict'
import { errorCode, targetHost, domainFrom, splitAddress } from '../src/errors.js'

test('a server reason code wins over the HTTP status', () => {
  assert.equal(errorCode(400, { error: 'ownership_unverified' }), 'ownership_unverified')
})

test('free text, HTML pages and missing bodies stay a plain status', () => {
  assert.equal(errorCode(500, { error: 'db error' }), 'HTTP 500')
  assert.equal(errorCode(502, null), 'HTTP 502')
  assert.equal(errorCode(400, { error: { a: 1 } }), 'HTTP 400')
})

test('target host with and without scheme', () => {
  assert.equal(targetHost('https://App.example.com/a?b'), 'app.example.com')
  assert.equal(targetHost('app.example.com/login'), 'app.example.com')
  assert.equal(targetHost(''), '')
  assert.equal(targetHost('https://'), '')
})

test('splitAddress: domain and path of a proven address, null for any other', () => {
  const domains = ['app.example.com']
  assert.deepEqual(splitAddress('https://App.example.com/a?b=1#c', domains), { host: 'app.example.com', path: '/a?b=1#c' })
  assert.deepEqual(splitAddress('https://app.example.com?x', domains), { host: 'app.example.com', path: '/?x' })
  for (const url of ['', 'http://app.example.com/', 'https://app.example.com:8443/', 'https://u@app.example.com/', 'https://other.example/']) {
    assert.equal(splitAddress(url, domains), null, url)
  }
})

test('a domain is read from a pasted address, umlauts included', () => {
  assert.equal(domainFrom(' https://App.example.com/a?b '), 'app.example.com')
  assert.equal(domainFrom('müller.example'), 'xn--mller-kva.example')
  assert.equal(domainFrom('no domain'), 'no domain')
})
