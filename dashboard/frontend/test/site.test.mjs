import { test } from 'node:test'
import assert from 'node:assert/strict'
import { beyondSite, fitsSite, runAddress, siteOf, testSite } from '../src/site.js'

test('siteOf cuts scheme, path and query', () => {
  for (const t of ['https://A.example', 'https://a.example/?lh=x', 'a.example', 'http://a.example/p#x']) {
    assert.equal(siteOf(t), 'a.example')
  }
  assert.equal(siteOf('https://a.example:8443/x'), 'a.example:8443')
  assert.equal(siteOf(''), '')
})

test('the address of a load test carries its path', () => {
  const run = (target, params) => runAddress({ target, kpis: { params } })
  assert.equal(run('https://a.example/', { path: '/kurse?x=1', plan: '' }), 'https://a.example/kurse?x=1')
  assert.equal(run('a.example', { path: '/kurse' }), 'a.example/kurse')
  assert.equal(run('https://a.example/kurse', { path: '/kurse' }), 'https://a.example/kurse')
  assert.equal(run('https://a.example/', { path: '/', plan: 'uuid' }), 'https://a.example/')
  assert.equal(runAddress({ target: 'https://a.example/x' }), 'https://a.example/x')
  assert.equal(runAddress({}), '')
})

test('the line below the domain stays empty for the start page', () => {
  for (const home of ['https://a.example', 'https://a.example/', 'a.example:8443/', '', undefined]) assert.equal(beyondSite(home), '')
  for (const page of ['https://a.example/shop', 'a.example/shop/', 'https://a.example/?id=2']) assert.equal(beyondSite(page), page)
})

test('a saved test fits its own website, one without a website fits all', () => {
  assert.equal(testSite({ address: 'https://shop.example/cart', target: 'a.example' }), 'shop.example')
  assert.ok(fitsSite({ target: 'a.example' }, 'a.example') && !fitsSite({ target: 'a.example' }, 'b.example'))
  assert.ok(!fitsSite({ target: 'a.example', address: 'https://b.example/x' }, 'a.example'))
  assert.ok(fitsSite({ target: '', address: '' }, 'b.example') && fitsSite({ target: 'a.example' }, ''))
})
