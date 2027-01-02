// Pages per run in the settings and the start dialog.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { folderOf, foldersOf } from '../src/checks.js'
import { findsPages, lacksPages, pageMinutes, pickable, runTime, validCount } from '../src/pagecount.js'
import { pageWithMost } from '../src/resultsections.js'

test('any number up to the limit of the edition; the time grows with the pages', () => {
  assert.deepEqual(
    [1, 57, 200, 201, 0, '', 1.5, 'x'].map((n) => validCount(n, 200)),
    [true, true, true, false, false, false, false, false],
  )
  assert.deepEqual([pageMinutes('lighthouse', 10), pageMinutes('accessibility', 20), pageMinutes('accessibility', 1)], [5, 4, 1])
  assert.deepEqual(
    [runTime('lighthouse', 10), runTime('lighthouse', 200), runTime('lighthouse', 300, (v) => v.toLocaleString('de'))],
    ['5 min', '1.5 h', '2,5 h'],
  )
  assert.ok(!findsPages('security') && !findsPages('constructor'))
})

test('a long list can be narrowed to a part of the website, the one with most to do first', () => {
  const row = (path, state = 'ok') => ({ url: 'https://a.example' + path, state })
  assert.deepEqual(
    ['/', '/a', '/blog/x', '/de/blog/x', '/de/kontakt'].map((p) => folderOf('https://a.example' + p)),
    ['/', '/', '/blog', '/de/blog', '/'],
  )
  const blog = Array.from({ length: 20 }, (_, i) => row('/blog/' + i))
  assert.deepEqual(foldersOf([...blog, row('/shop/1', 'failed')]), [], 'a short list needs no choice')
  assert.deepEqual(foldersOf([...blog, ...Array.from({ length: 8 }, (_, i) => row('/shop/' + i, i ? 'ok' : 'failed'))]), [
    { path: '/shop', n: 8, bad: 1 },
    { path: '/blog', n: 20, bad: 0 },
  ])
})

test('page with most to do: serious findings outweigh many small ones, hidden ones do not count', () => {
  const f = (url, name, severity, hidden = false) => ({ tool: 'axe', url, name, severity, hidden })
  const small = ['a', 'b', 'c'].map((n) => f('/a', n, 'low'))
  assert.deepEqual(pageWithMost([...small, f('/b', 'x', 'high')]), { url: '/b', n: 1 })
  assert.deepEqual(pageWithMost([...small, f('/b', 'x', 'high', true), f('/b', 'y', 'low')]), { url: '/a', n: 3 })
  assert.equal(pageWithMost(small), null)
})

test('pages to pick: only those of the domain, none without a list', () => {
  assert.deepEqual(
    pickable(
      [
        { url: 'https://a.example/x', domain: 'a.example' },
        { url: 'https://b.example/', domain: 'b.example' },
      ],
      'a.example',
    ),
    ['https://a.example/x'],
  )
  assert.deepEqual(pickable(undefined, 'a.example'), [])
})

test('page list without a page on the chosen domain: the start dialog has to say so', () => {
  const pages = [{ url: 'https://a.example/x', domain: 'a.example' }]
  assert.equal(lacksPages(pages, 'https://a.example/'), false)
  assert.equal(lacksPages(pages, ' https://b.example/start '), true)
  assert.equal(lacksPages([], 'a.example'), true)
  assert.equal(lacksPages(pages, ''), false, 'no address yet')
})
