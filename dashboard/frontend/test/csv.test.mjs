// CSV export. Run: npm test (node --test).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toCsv } from '../src/csv.js'

const cell = (v) => toCsv([{ v }], [{ label: 'v', value: (r) => r.v }]).slice('v\n'.length)

test('texts that a spreadsheet would run as a formula stay text', () => {
  assert.equal(cell('=1+1'), "'=1+1")
  assert.equal(cell('@SUM(A1)'), "'@SUM(A1)")
  assert.equal(cell('+49'), "'+49")
  assert.equal(cell('-cmd'), "'-cmd")
  assert.equal(cell('=HYPERLINK("https://example.com","x")'), '"\'=HYPERLINK(""https://example.com"",""x"")"')
})

test('numbers, plain texts and a single dash are not changed', () => {
  assert.equal(cell(-5), '-5')
  assert.equal(cell('a=b'), 'a=b')
  assert.equal(cell('-'), '-')
  assert.equal(cell(null), '')
  assert.equal(cell('a,"b"'), '"a,""b"""')
})
