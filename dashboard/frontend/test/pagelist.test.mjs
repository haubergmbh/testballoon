// The pages for the tests as one list per website.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filterPages, markedOf, pageRows, switched } from '../src/pagelist.js'

const page = (path, more) => ({ url: 'https://a.example' + path, domain: 'a.example', ...more })
const data = {
  pages: [page('/p10'), page('/p9', { found: true }), page('/'), { url: 'https://b.example/x', domain: 'b.example' }],
  off: [page('/off')],
  found: [page('/course?id=2', { login: true })],
  titles: { 'https://a.example/course?id=2': 'Chemistry' },
}

test('one website: start page first, once, then by address', () => {
  const rows = pageRows(data, 'a.example')
  assert.deepEqual(
    rows.map((r) => [r.path, r.on, r.from]),
    [
      ['/', true, 'start'],
      ['/course?id=2', false, 'found'],
      ['/off', false, 'hand'],
      ['/p9', true, 'found'],
      ['/p10', true, 'hand'],
    ],
  )
  assert.deepEqual([rows[1].title, rows[1].login], ['Chemistry', true])
  assert.deepEqual(pageRows(null, 'a.example'), [])
  assert.equal(pageRows({}, 'a.example').length, 1)
})

test('search in title and address, every word counts; state and folder', () => {
  const rows = pageRows({ pages: [page('/blog'), page('/blog/a'), page('/blog/b')], found: data.found, titles: data.titles }, 'a.example')
  const paths = (f) => filterPages(rows, f).map((r) => r.path)
  assert.deepEqual(paths({ query: ' CHEM id=2 ' }), ['/course?id=2'])
  assert.deepEqual(paths({ query: 'chem blog' }), [])
  assert.deepEqual(paths({ state: 'off' }), ['/course?id=2'])
  assert.deepEqual(paths({ folder: '/blog', state: 'on' }), ['/blog', '/blog/a', '/blog/b'])
  assert.equal(paths({}).length, 5)
})

test('a switch shows at once what the server will answer', () => {
  const rows = (d) => pageRows(d, 'a.example').map((r) => [r.path, r.on, r.from])
  const on = switched(data, ['https://a.example/course?id=2', 'https://a.example/off'], true)
  assert.deepEqual(rows(on).slice(1, 3), [
    ['/course?id=2', true, 'found'],
    ['/off', true, 'hand'],
  ])
  assert.deepEqual(rows(switched(on, ['https://a.example/off'], false))[2], ['/off', false, 'hand'])
})

test('an action on several pages takes the marked ones in view, never the start page', () => {
  const rows = pageRows(data, 'a.example')
  const marks = new Set(rows.map((r) => r.url))
  assert.deepEqual(
    markedOf(filterPages(rows, { state: 'on' }), marks).map((r) => r.path),
    ['/p9', '/p10'],
  )
  assert.deepEqual(markedOf(rows, new Set()), [])
})
