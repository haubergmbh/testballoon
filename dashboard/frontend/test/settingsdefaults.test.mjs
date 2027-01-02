import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applySettings, defaultsFor, hasDefaults, resetConfig, settingsOf, withDefaults } from '../src/settingsdefaults.js'

const meta = {
  zones: [
    { uuid: 'z1', name: 'Nuremberg' },
    { uuid: 'z2', name: 'Singapore' },
  ],
}

test('unset settings open with a valid choice everywhere', () => {
  const load = withDefaults('performance', { threads: null }, meta)
  assert.deepEqual([load.threads, load.rampup, load.duration, load.target_path], [10, 10, 300, '/'])
  assert.equal(withDefaults('accessibility', {}).preset, 'wcag21aa')
  assert.deepEqual(withDefaults('lighthouse', { categories: ['pwa'], budgets: [] }), {
    target_path: '/',
    zone: '',
    max_pages: 10,
    max_depth: 0,
    form_factor: 'mobile',
    categories: ['performance', 'seo', 'best-practices'],
    budgets: {},
  })
  assert.equal(withDefaults('qa', {}, meta).zone, '')
})

test('stored values win, a ramp-up of 0 included; a removed zone falls back', () => {
  const load = withDefaults('performance', { threads: 50, rampup: 0, duration: 90 }, meta)
  assert.deepEqual([load.threads, load.rampup, load.duration], [50, 0, 90])
  const old = withDefaults('performance', { threads: 1, rampup: 0, duration: 5 }, meta)
  assert.deepEqual([old.threads, old.duration], [3, 60]) // stored before there was a minimum
  assert.equal(withDefaults('security', { zone: 'gone' }, meta).zone, '')
  assert.equal(withDefaults('security', { zone: 'z2' }, {}).zone, 'z2')
})

test('a reset keeps login data and the logo', () => {
  const qa = resetConfig('qa', {
    username: 'u',
    password: 'p',
    has_password: true,
    preset: 'moodle',
    role: 'admin',
    crawler_urls: ['https://a.example/'],
    schedule: 'daily',
    schedule_time: '04:00',
    target_path: '/x',
  })
  assert.deepEqual(qa, {
    username: 'u',
    password: 'p',
    has_password: true,
    preset: 'generic',
    role: '',
    crawler_urls: [],
    schedule: 'off',
    schedule_time: '',
    target_path: '/',
    zone: '',
  })
})

test('defaults are fresh copies; the project address and credentials have none', () => {
  defaultsFor('lighthouse').categories.push('x')
  assert.equal(defaultsFor('lighthouse').categories.length, 3)
  assert.deepEqual(['label', 'credentials', 'domain', 'qa'].map(hasDefaults), [false, false, false, true])
})

test('a settings profile never holds login data, and applying one keeps it', () => {
  const stored = {
    username: 'u',
    password: 'p',
    has_password: true,
    target_domain: 'a.example',
    schedule: 'daily',
    schedule_time: '04:00',
    preset: 'moodle',
    zone: 'z1',
    crawler_urls: ' https://a.example/ \n\nhttps://a.example/b',
  }
  const held = settingsOf('qa', stored)
  assert.deepEqual(Object.keys(held).sort(), ['crawler_urls', 'preset', 'role', 'target_path', 'zone'])
  assert.deepEqual(held.crawler_urls, ['https://a.example/', 'https://a.example/b'])
  const next = applySettings('qa', stored, { preset: 'wordpress', zone: 'gone', password: 'x', made_up: 1, schedule: 'weekly' }, meta)
  assert.deepEqual(
    [next.username, next.password, next.target_domain, next.preset, next.zone, next.made_up, next.schedule],
    ['u', 'p', 'a.example', 'wordpress', '', undefined, 'daily'],
  )
})
