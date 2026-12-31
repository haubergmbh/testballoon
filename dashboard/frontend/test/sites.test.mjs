import test from 'node:test'
import assert from 'node:assert/strict'
import { siteList } from '../src/sites.js'

const ROWS = [
  { site: 'www.example.com', runs: 2, hidden: 0, last: '2026-12-28 18:20:00+00:00' },
  { site: 'learn.example.com', runs: 8, hidden: 1, last: '2026-12-28 17:42:00+00:00' },
  { site: 'old.example.com', runs: 0, hidden: 3, last: null },
]

test('the choice holds the websites with runs, the domains of the dashboard and the chosen one, each once', () => {
  const list = siteList(
    ROWS,
    [
      { domain: 'https://www.example.com/', label: 'Shop' },
      { domain: 'new.example.com', label: '' },
    ],
    'typed.example.com',
  )
  assert.deepEqual(
    list.map((r) => [r.site, r.runs, r.label]),
    [
      ['www.example.com', 2, 'Shop'],
      ['learn.example.com', 8, ''],
      ['old.example.com', 0, ''],
      ['new.example.com', 0, ''],
      ['typed.example.com', 0, ''],
    ],
  )
  assert.deepEqual(siteList(null), [])
})
