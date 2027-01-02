import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DICT } from '../src/i18n.js'
import { criteriaOf, referenceOf } from '../src/references.js'

const t = (key, v) => (assert.ok(DICT[key], key), v ? `${key} ${v.n}` : key)

test('WCAG: criteria become numbers and lead to the W3C', () => {
  assert.deepEqual(criteriaOf('wcag2aa, wcag21aa, wcag143, wcag1412'), ['1.4.3', '1.4.12'])
  const ref = referenceOf({ tool: 'axe', name: 'Links must have discernible text', reference: 'wcag2a, wcag244' }, t)
  assert.deepEqual([ref.label, ref.title], ['ref.label 2.4.4', 'finding.links-without-text.title'])
  assert.deepEqual(ref.links, [{ href: 'https://www.w3.org/WAI/WCAG22/Understanding/link-purpose-in-context.html', text: 'ref.wcag 2.4.4' }])
})

test('CWE has a link, an audit its explanation, everything else stays as it is', () => {
  const zap = referenceOf({ tool: 'zap', name: 'Something', reference: 'CWE-693' }, t)
  assert.deepEqual([zap.label, zap.links[0].href], ['CWE-693', 'https://cwe.mitre.org/data/definitions/693.html'])
  const audit = referenceOf({ tool: 'lighthouse', name: 'x', reference: 'audit:unused-css-rules' }, t)
  assert.deepEqual([audit.title, audit.links], ['audit.unused-css-rules.title', []])
  for (const f of [
    { tool: 'axe', name: 'New', reference: 'cat.color, best-practice' },
    { tool: 'lighthouse', name: 'x', reference: 'audit:toString' },
    { tool: 'playwright', name: 'Page answers with 404', reference: 'https://x/' },
    { tool: 'axe', name: 'x', reference: '' },
  ])
    assert.equal(referenceOf(f, t), null, f.reference)
})
