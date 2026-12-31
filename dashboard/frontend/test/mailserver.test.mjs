import assert from 'node:assert/strict'
import test from 'node:test'
import { mailForm, mailPasswordKept, mailSecurity } from '../src/mailserver.js'

const SERVER = { host: 'mail.example.com', port: 587, security: 'starttls', user: 'u', from: 'a@example.com', has_password: true }

test('an empty server starts with the usual values', () => {
  assert.deepEqual(mailForm({ host: '', port: '', security: '', user: '', from: '' }), {
    host: '',
    port: '587',
    security: 'starttls',
    user: '',
    password: '',
    from: '',
  })
})

test('the port follows the encryption unless it is a special one', () => {
  assert.equal(mailSecurity(mailForm(SERVER), 'tls').port, '465')
  assert.equal(mailSecurity({ ...mailForm(SERVER), port: '2525' }, 'tls').port, '2525')
})

test('the password stays only for the same server and user', () => {
  const form = mailForm(SERVER)
  assert.equal(mailPasswordKept(form, SERVER), true)
  assert.equal(mailPasswordKept({ ...form, from: 'b@example.com' }, SERVER), true)
  for (const upd of [{ host: 'evil.example' }, { port: '25' }, { security: 'none' }, { user: 'x' }]) {
    assert.equal(mailPasswordKept({ ...form, ...upd }, SERVER), false)
  }
  assert.equal(mailPasswordKept(form, { ...SERVER, has_password: false }), false)
})
