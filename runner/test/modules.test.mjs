import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checksOf as a11yChecks } from '../modules/a11y.mjs'
import { certFindings, checksOf as baseChecks, finalAnswer, headerFindings } from '../modules/basecheck.mjs'
import { checksOf as qaChecks, onlyArea, reportToResult, specProblem } from '../modules/qa.mjs'
import { MODULES } from '../modules/index.mjs'

const U = 'https://app.example.com/'

test('registry has the five modules, each with validate + run', () => {
  assert.deepEqual(Object.keys(MODULES).sort(), ['a11y', 'basecheck', 'lighthouse', 'loadtest', 'qa'])
  for (const m of Object.values(MODULES)) assert.equal(typeof m.validate, 'function') || assert.equal(typeof m.run, 'function')
})

test('every module refuses non-https targets', () => {
  for (const [kind, m] of Object.entries(MODULES)) {
    const params =
      { qa: { spec: "import { test } from '@playwright/test'; test('a', async () => {});" }, loadtest: { threads: 1, rampup: 0, duration: 1, zone: 'nbg1' } }[
        kind
      ] || {}
    assert.notEqual(m.validate(params, { target_url: 'http://app.example.com/' }), '', kind)
    assert.notEqual(m.validate(params, { target_url: 'https://u:p@app.example.com/' }), '', kind)
    assert.equal(m.validate(params, { target_url: U }), '', kind)
  }
  assert.notEqual(MODULES.a11y.validate({ max_urls: 501 }, { target_url: U }), '')
  assert.notEqual(MODULES.lighthouse.validate({ categories: ['accessibility'] }, { target_url: U }), '')
  assert.equal(MODULES.lighthouse.validate({ categories: ['seo', 'pwa'] }, { target_url: U }), '') // saved before Lighthouse 13
})

test('further pages: any number of the same origin, nothing else', () => {
  const pages = Array.from({ length: 300 }, (_, n) => `${U}course/view.php?id=${n}`)
  for (const kind of ['a11y', 'lighthouse', 'basecheck']) {
    const check = (urls) => MODULES[kind].validate({ urls }, { target_url: U })
    assert.equal(check(pages), '', kind)
    for (const bad of [['https://other.example/'], ['http://app.example.com/'], ['https://u:p@app.example.com/'], ['x'], 'x', Array(5001).fill(U)]) {
      assert.notEqual(check(bad), '', kind)
    }
  }
})

test('basecheck: a bare response yields the header findings', () => {
  const f = headerFindings(U, new Headers(), ['sid=1; Path=/'])
  const names = f.map((x) => x.name)
  for (const n of [
    'Strict-Transport-Security missing',
    'Content-Security-Policy missing',
    'Clickjacking protection missing',
    'Cookie sid without Secure',
    'Cookie sid without HttpOnly',
    'Cookie sid without SameSite',
  ])
    assert.ok(names.includes(n), n)
  assert.ok(f.every((x) => x.tool === 'basecheck'))
})

test('basecheck: a hardened response is clean', () => {
  const h = new Headers({
    'strict-transport-security': 'max-age=31536000',
    'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=()',
  })
  assert.deepEqual(headerFindings(U, h, ['sid=1; Secure; HttpOnly; SameSite=Lax']), [])
})

test('basecheck: the headers are those of the page behind a redirect, never of another website', async () => {
  const answers = {
    [U]: [303, { location: '/login/index.php', 'set-cookie': 'sid=1; Path=/' }],
    [`${U}login/index.php`]: [200, { 'x-frame-options': 'sameorigin', 'set-cookie': 'sid=2; Secure; Path=/' }],
    [`${U}away`]: [302, { location: 'https://other.example.org/', 'x-frame-options': 'deny' }],
    [`${U}loop`]: [302, { location: '/loop' }],
  }
  const asked = []
  const get = async (url) => {
    asked.push(url)
    const [status, headers] = answers[url]
    return new Response(null, { status, headers })
  }
  const start = await finalAnswer(U, get)
  assert.equal(start.headers.get('x-frame-options'), 'sameorigin')
  assert.deepEqual(start.cookies, ['sid=2; Secure; Path=/'])
  assert.equal((await finalAnswer(`${U}away`, get)).headers.get('x-frame-options'), 'deny')
  assert.deepEqual(asked, [U, `${U}login/index.php`, `${U}away`])
  await finalAnswer(`${U}loop`, get)
  assert.equal(asked.length, 9)
})

test('basecheck: certificate expiry', () => {
  const now = Date.parse('2026-12-25T00:00:00Z')
  assert.deepEqual(certFindings(U, { valid_to: 'Dec 25 00:00:00 2027 GMT' }, now), [])
  assert.equal(certFindings(U, { valid_to: 'Jan 10 00:00:00 2027 GMT' }, now)[0].severity, 'medium')
  assert.equal(certFindings(U, { valid_to: 'Dec 30 00:00:00 2026 GMT' }, now)[0].severity, 'high')
  assert.equal(certFindings(U, null, now)[0].severity, 'high')
})

test('qa: the spec rules match db/speclib.py', () => {
  const ok = "import { test, expect } from '@playwright/test';\ntest('a', async ({ page }) => { await page.goto('/'); });"
  assert.equal(specProblem(ok), '')
  const shared = JSON.parse(readFileSync(new URL('../../db/fixtures/spec_validator_cases.json', import.meta.url), 'utf8'))
  for (const c of shared.cases) assert.equal(specProblem(c.spec), c.reason, c.name)
  assert.equal(specProblem(''), 'empty spec')
  assert.equal(specProblem("test('a', () => {})"), 'not a Playwright test (missing @playwright/test import)')
  assert.equal(specProblem(`${ok}\nimport fs from 'node:fs';`), 'disallowed import: node:fs')
  assert.equal(specProblem(`${ok}\nrequire('fs')`), 'require() is not allowed')
  assert.equal(specProblem(`${ok}\nawait import('fs')`), 'dynamic import() is not allowed')
  assert.equal(specProblem(`${ok}\neval('1')`), 'eval() is not allowed')
  assert.equal(specProblem(`${ok}\n${'x'.repeat(102400)}`), 'spec too large (max 100 KB)')
})

test('qa: report → contract, failures carry screenshot and trace', () => {
  const report = {
    config: { version: '1.66.1' },
    stats: { expected: 1, unexpected: 1, skipped: 0, flaky: 0, duration: 1200 },
    suites: [
      {
        specs: [{ title: 'ok', tests: [{ status: 'expected', results: [{}] }] }],
        suites: [
          {
            specs: [
              {
                title: 'login',
                tests: [
                  {
                    status: 'unexpected',
                    results: [
                      {
                        error: { message: '\u001b[31mTimeout\u001b[39m' },
                        attachments: [
                          { name: 'screenshot', contentType: 'image/png', path: '/w/out/pw/a/test-failed-1.png' },
                          { name: 'trace', contentType: 'application/zip', path: '/w/out/pw/a/trace.zip' },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
  const r = reportToResult(report, '/w', 5)
  assert.equal(r.passed, 1)
  assert.equal(r.failed, 1)
  assert.equal(r.schema_ok, true)
  assert.equal(r.findings[0].detail, 'Timeout')
  assert.deepEqual(r._screenshots, [{ file: 'pw/a/test-failed-1.png', kind: 'failure', name: 'login', group_key: 'login', page_url: '' }])
  assert.deepEqual(r._traces, [{ file: 'pw/a/trace.zip', label: 'login' }])
  const none = reportToResult(null, '/w', 5)
  assert.equal(none.failed, 1)
  assert.equal(none.schema_ok, false)
})

test('qa: a failure picture names its page, without anything secret or personal', () => {
  const shown = (...notes) => {
    const files = [1, 2].map((n) => ({ name: 'screenshot', contentType: 'image/png', path: `/w/out/${n}.png` }))
    const noted = notes.map((body) => ({ name: 'failure-pages', contentType: 'application/json', body: Buffer.from(body).toString('base64') }))
    const t = { status: 'unexpected', results: [{ attachments: [...files, ...noted] }] }
    return reportToResult({ suites: [{ specs: [{ title: 'a', tests: [t] }] }] }, '/w', 5)._screenshots.map((s) => s.page_url)
  }
  assert.deepEqual(shown('["https://a.example/course/view.php?id=2#top","https://b.example/"]'), [
    'https://a.example/course/view.php?id=2',
    'https://b.example/',
  ])
  assert.deepEqual(shown('["https://u:p@a.example/x?token=abc","https://a.example/login/logout.php?sesskey=abc"]'), [
    'https://a.example/x',
    'https://a.example/login/logout.php',
  ])
  assert.deepEqual(shown('["javascript:alert(1)",7]'), ['', ''])
  for (const odd of ['["https://a.example/"]', '{}', 'oops']) assert.deepEqual(shown(odd), ['', '']) // rather none than a wrong one
  assert.deepEqual(shown(), ['', ''])
})

test('qa: login placeholders become JSON literals, the password is masked', async () => {
  const { fillIdentity } = await import('../modules/qa.mjs')
  const { maskSecret } = await import('../lib/login.mjs')
  const spec = "await f('{{username}}'); await g(\"{{password}}\"); h('{{other}}')"
  const out = fillIdentity(spec, { username: "o'brien", password: 'p"w\');process.exit(1)//' })
  assert.equal(out, `await f(${JSON.stringify("o'brien")}); await g(${JSON.stringify('p"w\');process.exit(1)//')}); h('{{other}}')`)
  assert.equal(fillIdentity(spec, null), spec)
  assert.equal(maskSecret('bad pw s3cr3t here s3cr3t', 's3cr3t'), 'bad pw *** here ***')
  assert.equal(maskSecret('x', ''), 'x')
})

test('qa: every test is listed, passed ones included', () => {
  const body = (o) => Buffer.from(JSON.stringify(o)).toString('base64')
  const one = (title, status, result = {}, projectName = 'desktop') => ({ title, tests: [{ status, projectName, results: [result] }] })
  const page = (url, state) => ({ duration: 5, attachments: [{ name: 'page-state', contentType: 'application/json', body: body({ url, state }) }] })
  const list = qaChecks({
    suites: [
      {
        specs: [
          one('login', 'expected', { duration: 1200, steps: [{ title: 'open' }, { title: 'send', error: {} }] }),
          one('cart', 'unexpected', { duration: 9, error: { message: '\u001b[31mTimeout\u001b[39m\nstack' } }),
          one('news', 'flaky'),
          one('off', 'skipped'),
          one(`reachable: ${U}a`, 'expected', page(`${U}a`, 'closed'), 'mobile·guest'),
          one(`reachable: ${U}b`, 'unexpected'),
        ],
      },
    ],
  })
  assert.deepEqual(
    list.map((c) => c.state),
    ['ok', 'failed', 'flaky', 'skipped', 'closed', 'failed'],
  )
  assert.deepEqual(list[0], {
    name: 'login',
    url: '',
    role: '',
    device: 'desktop',
    ms: 1200,
    state: 'ok',
    note: '',
    steps: [{ name: 'open' }, { name: 'send', failed: true }],
  })
  assert.equal(list[1].note, 'Timeout')
  assert.deepEqual([list[4].name, list[4].url, list[4].role, list[4].device], ['', `${U}a`, 'guest', 'mobile'])
  assert.equal(list[5].url, `${U}b`, 'a page that never answered is still named')
})

test('a11y: one check per page and visitor, pages it never reached are named', () => {
  const pages = [
    { url: U, states: { guest: 'open' }, findings: { guest: 2 }, rules: { guest: 40 } },
    { url: `${U}x`, states: { guest: 'error' }, findings: {} },
    { url: `${U}y`, states: { guest: 'closed' }, findings: {} },
    { url: `${U}z`, states: {}, findings: {} },
  ]
  assert.deepEqual(
    a11yChecks(
      pages,
      false,
      pages.map((p) => p.url),
    ).map((c) => [c.url.slice(U.length), c.role, c.state, c.rules]),
    [
      ['', '', 'ok', 40],
      ['x', '', 'failed', undefined],
      ['y', '', 'closed', undefined],
      ['z', '', 'skipped', undefined],
    ],
  )
  assert.equal(a11yChecks(pages, true)[0].role, 'guest')
})

test('basecheck: every point is listed with its findings', () => {
  const findings = [...headerFindings(U, new Headers(), ['sid=1']), ...certFindings(U, null)]
  const list = baseChecks(U, { findings, reachable: true, cookies: true, pages: [{ url: `${U}a`, reachable: false, finds: ['Page not reachable'] }] })
  assert.deepEqual(
    list.map((c) => c.name),
    ['cert', 'redirect', 'hsts', 'csp', 'nosniff', 'frame', 'referrer', 'permissions', 'cookies', 'page'],
  )
  assert.deepEqual(
    list.filter((c) => !c.finds.length).map((c) => c.name),
    ['redirect'],
  )
  assert.equal(new Set(list.slice(0, 9).flatMap((c) => c.finds)).size, new Set(findings.map((f) => f.name)).size, 'no finding without a point')
  assert.equal(list.at(-1).state, 'failed')
  const down = baseChecks(U, { findings: [], reachable: false, cookies: false, pages: [] })
  assert.deepEqual([down.length, down.find((c) => c.name === 'hsts').state], [8, 'skipped'], 'nothing is good that was not looked at')
})

test('only the comparison of roles stays in the released area, one role searches the whole website', () => {
  assert.equal(onlyArea({ roles: ['guest', 'student', 'trainer'] }), true)
  for (const params of [{ roles: ['guest'] }, { roles: ['trainer'], shots: true }, {}]) assert.equal(onlyArea(params), false)
})
