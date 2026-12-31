// Unit tests for the AI-evaluation view's pure helpers. Run: npm test (node --test).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AI_STEPS, nextStep, answerBlocks, aiForm, aiKeyKept, inlineParts, verdictClass, verdictKey, VERDICT_CLASS } from '../src/aieval.js'

test('verdictClass maps known verdicts case-insensitively', () => {
  assert.equal(verdictClass('ok'), 'text-bg-success')
  assert.equal(verdictClass('OK'), 'text-bg-success')
  assert.equal(verdictClass('Attention'), 'text-bg-warning')
  assert.equal(verdictClass('critical'), 'text-bg-danger')
  assert.equal(verdictClass('fail'), 'text-bg-danger')
})

test('verdictClass falls back to neutral for unknown/empty', () => {
  assert.equal(verdictClass('weird'), 'text-bg-secondary')
  assert.equal(verdictClass(''), 'text-bg-secondary')
  assert.equal(verdictClass(null), 'text-bg-secondary')
  assert.equal(verdictClass(undefined), 'text-bg-secondary')
})

test('VERDICT_CLASS covers the documented vocabulary', () => {
  for (const v of ['ok', 'attention', 'critical']) {
    assert.ok(VERDICT_CLASS[v], `missing mapping for ${v}`)
  }
})

test('AI provider form: first setup starts with the first provider, the key is never prefilled', () => {
  const providers = { openai: 'https://api.openai.com/v1', custom: '' }
  assert.deepEqual(aiForm({ provider: '', address: '', model: '', has_key: false }, providers), {
    provider: 'openai',
    address: 'https://api.openai.com/v1',
    model: '',
    key: '',
  })
  assert.deepEqual(aiForm({ provider: 'custom', address: 'http://llm.lan/v1', model: 'm', has_key: true }, providers), {
    provider: 'custom',
    address: 'http://llm.lan/v1',
    model: 'm',
    key: '',
  })
})

test('the stored AI key is kept for the same provider and address only', () => {
  const stored = { provider: 'openai', address: 'https://api.openai.com/v1', has_key: true }
  assert.equal(aiKeyKept({ provider: 'openai', address: 'https://api.openai.com/v1/' }, stored), true)
  assert.equal(aiKeyKept({ provider: 'openai', address: 'https://other.example/v1' }, stored), false)
  assert.equal(aiKeyKept({ provider: 'custom', address: 'https://api.openai.com/v1' }, stored), false)
  assert.equal(aiKeyKept({ provider: 'openai', address: 'https://api.openai.com/v1' }, { ...stored, has_key: false }), false)
})

test('known verdicts have a translated label, others are shown as stored', () => {
  assert.equal(verdictKey('Critical'), 'ai.verdict.critical')
  assert.equal(verdictKey('something'), '')
  assert.equal(verdictKey(null), '')
})

test('answer: code between fences is separated and loses the indent of its fence, an open fence runs to the end', () => {
  assert.deepEqual(answerBlocks('1. Add this:\n   ```nginx\n   add_header X 1;\n     deeper\n   ```\n\n2. Reload.'), [
    { type: 'steps', start: 1, nested: false, items: ['Add this:'] },
    { type: 'code', text: 'add_header X 1;\n  deeper' },
    { type: 'steps', start: 2, nested: false, items: ['Reload.'] },
  ])
  assert.deepEqual(answerBlocks('```\n  cut off'), [{ type: 'code', text: '  cut off' }])
  assert.deepEqual(answerBlocks('```\n```'), [])
  assert.deepEqual(answerBlocks(null), [])
})

test('answer: headings, paragraphs and lists', () => {
  assert.deepEqual(answerBlocks('### Cause ###\nOne\ntwo\n\nThree\n- a\n  more\n\n- b\n  - c\nEnd'), [
    { type: 'heading', text: 'Cause' },
    { type: 'text', text: 'One\ntwo' },
    { type: 'text', text: 'Three' },
    { type: 'list', start: 1, nested: false, items: ['a\nmore', 'b'] },
    { type: 'list', start: 1, nested: true, items: ['c\nEnd'] },
  ])
  assert.deepEqual(answerBlocks('1. a\n\nAfter'), [
    { type: 'steps', start: 1, nested: false, items: ['a'] },
    { type: 'text', text: 'After' },
  ])
  assert.deepEqual(answerBlocks('2026. was a year\n-5 degrees'), [{ type: 'text', text: '2026. was a year\n-5 degrees' }])
})

test('answer: only code and strong inside a line, markup stays text', () => {
  assert.deepEqual(inlineParts('Use `**x**` **now** <b>2 * 3</b>'), [
    { type: 'text', text: 'Use ' },
    { type: 'code', text: '**x**' },
    { type: 'text', text: ' ' },
    { type: 'strong', text: 'now' },
    { type: 'text', text: ' <b>2 * 3</b>' },
  ])
  assert.deepEqual(inlineParts(''), [])
})

test('progress: one step at a time, never back', () => {
  assert.equal(nextStep(0, 'wait'), 1)
  assert.equal(nextStep(AI_STEPS.indexOf('wait'), 'wait'), AI_STEPS.indexOf('wait'))
  assert.equal(nextStep(3, 'collect'), 3)
  assert.equal(nextStep(2, ''), 2)
})
