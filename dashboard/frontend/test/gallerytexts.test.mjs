import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DICT } from '../src/i18n.js'

const source = ['Gallery', 'AnnotateModal', 'SitemapGraph'].map((f) => readFileSync(new URL(`../src/components/${f}.jsx`, import.meta.url), 'utf8')).join('\n')

test('gallery, sitemap and editor only use texts that exist, and every text is used', () => {
  const used = new Set(source.match(/'(?:gal|ann)\.[\w.]+'/g).map((k) => k.slice(1, -1)))
  for (const tool of source.match(/const TOOLS = \[(.*)\]/)[1].match(/\w+/g)) used.add('ann.tool.' + tool)
  used.delete('ann.tool.')
  assert.deepEqual(
    [...used].filter((k) => !DICT[k]),
    [],
  )
  assert.deepEqual(
    Object.keys(DICT).filter((k) => /^(gal|ann)\./.test(k) && !used.has(k)),
    [],
  )
})

test('no fixed text is left in the markup', () => {
  assert.deepEqual(source.match(/(?:title|aria-label|placeholder)="[^"]*"/g) || [], [])
})
