// Standard suites and page screenshots against a small local site. The browser part needs Chromium.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { allowedByDimensions, capture, followable, groupKey, MAX_TOTAL_BYTES } from '../lib/capture.mjs'
import { roleSessions, signOut, usableIdentities } from '../lib/login.mjs'
import qa, { projectsOf } from '../modules/qa.mjs'
import { collect } from '../src/jobs.mjs'

const U = 'https://app.example.com/'
const job = (params) => ({ target_url: U, params })

test('qa: suite params are checked', () => {
  const ok = (p) => qa.validate(p, job(p))
  assert.equal(ok({ suite: 'smoke' }), '')
  assert.equal(ok({ suite: 'journey', app: 'moodle', devices: ['desktop', 'iphone'], max_urls: 20, limit_s: 300 }), '')
  assert.equal(ok({ suite: 'scope', urls: [`${U}course/view.php?id=2`], scope_prefix: U }), '')
  assert.equal(ok({ suite: 'scope', urls: Array.from({ length: 400 }, (_, n) => `${U}${n}`), max_urls: 400 }), '')
  for (const bad of [
    { suite: 'x' },
    { suite: '../smoke' },
    { suite: 'smoke', app: 'joomla' },
    { suite: 'smoke', devices: ['__proto__'] },
    { suite: 'scope' },
    { suite: 'scope', urls: ['https://other.example.com/'] },
    { suite: 'smoke', max_urls: 501 },
    { suite: 'smoke', limit_s: 1 },
    { suite: 'smoke', scope_prefix: 'https://other.example.com/' },
    { suite: 'smoke', dims: [{}] },
  ]) {
    assert.notEqual(ok(bad), '', JSON.stringify(bad))
  }
})

test('login: only identities that can sign in, each label once', () => {
  const list = [
    { label: 'student', otl_token: 't', otl_endpoint: `${U}otl.php` },
    { label: 'admin', username: 'a', password: 'b' },
    { label: 'admin', username: 'c', password: 'd' },
    { label: 'empty', username: 'a' },
    { username: 'a', password: 'b' },
  ]
  assert.deepEqual(
    usableIdentities(list, 'moodle').map((i) => [i.label, i.strategy.kind]),
    [
      ['student', 'otl'],
      ['admin', 'form'],
    ],
  )
  assert.deepEqual(
    usableIdentities(list, '').map((i) => i.label),
    ['student'],
  )
  assert.deepEqual(
    projectsOf(
      ['desktop', 'pixel'],
      [
        { label: 'a', state: '1' },
        { label: 'b', state: '2' },
      ],
    ).map((p) => p.name),
    ['desktop·a', 'desktop·b', 'pixel·a', 'pixel·b'],
  )
})

test('capture: keys and crawl limits', () => {
  assert.equal(groupKey(`${U}a/#x`, 'desktop'), 'https://app.example.com/a')
  assert.equal(groupKey(U, 'iphone'), 'iphone|https://app.example.com')
  const dims = [{ param: 'lang', values: ['de', 'en'] }]
  assert.equal(allowedByDimensions(`${U}?lang=de`, dims), true)
  assert.equal(allowedByDimensions(`${U}?lang=fr`, dims), false)
  const scope = { origin: 'https://app.example.com', scopePrefix: `${U}course/`, dims }
  assert.equal(followable(`${U}course/1`, scope), true)
  assert.equal(followable(`${U}blog`, scope), false)
  assert.equal(followable('https://app.example.com.evil.test/course/', scope), false)
  assert.equal(followable(`${U}course/1?lang=de`, scope), true, 'a language somebody asked for')
  for (const path of ['course/logout', 'course/a.pdf', 'course/?edit=1']) assert.equal(followable(U + path, scope), false, path)
})

const noBrowser = !existsSync(chromium.executablePath()) && 'no Chromium'

let onSlow = () => {} // when /slow is asked for, which does not answer in time

// A site with a login, a page that throws, and a missing image.
async function site(fn) {
  let calm = 1 // requests before /flip goes into maintenance
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    const signedIn = /sid=1/.test(req.headers.cookie || '')
    const html = (body, code = 200, headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'text/html', ...headers })
      res.end(`<!doctype html><title>t</title>${body}`)
    }
    if (url.pathname === '/login/index.php' && req.method === 'POST') {
      let body = ''
      req
        .on('data', (d) => {
          body += d
        })
        .on('end', () =>
          new URLSearchParams(body).get('password') === 'Geheim-1'
            ? html('', 303, { Location: '/my/', 'Set-Cookie': 'sid=1; Path=/' })
            : html('', 303, { Location: '/login/index.php' }),
        )
    } else if (url.pathname === '/login/index.php')
      html('<form method=post><input id=username name=username><input id=password name=password><button id=loginbtn>go</button></form>')
    else if (url.pathname === '/my/') signedIn ? html('<div id=region-main>hello</div>') : html('', 303, { Location: '/login/index.php' })
    else if (url.pathname === '/') html('<h1>home</h1><a href="/broken">b</a><a href="/?lang=fr">fr</a><a href="https://other.example.com/">x</a>')
    else if (url.pathname === '/broken') html('<p>x</p><img src="/gone.png"><script>throw new Error("boom")</script>')
    else if (url.pathname === '/slow') onSlow()
    else if (url.pathname === '/down') html('no', 503)
    else if (url.pathname === '/flip') calm-- > 0 ? html('fine') : html('maintenance', 503)
    else html('404', 404)
  })
  await new Promise((r) => {
    server.listen(0, '127.0.0.1', r)
  })
  try {
    await fn(`http://127.0.0.1:${server.address().port}/`)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

async function runQa(target, params, identity = null, more = {}) {
  const workdir = mkdtempSync(join(tmpdir(), 'qa-'))
  const outDir = join(workdir, 'out')
  mkdirSync(outDir)
  try {
    await qa.run({ job: { target_url: target, params: { limit_s: 120, ...params }, identity }, workdir, outDir, log: () => {}, ...more })
    const raw = readFileSync(join(outDir, 'result.json'), 'utf8')
    return { raw, ...collect(outDir) }
  } finally {
    rmSync(workdir, { recursive: true, force: true })
  }
}

test('suites: smoke with screenshots, browser findings and page limits', { skip: noBrowser }, () =>
  site(async (target) => {
    const r = await runQa(target, { suite: 'smoke', devices: ['desktop', 'pixel'], capture: true, dims: [{ param: 'lang', values: ['de'] }] })
    assert.deepEqual([r.contract.suite, r.contract.stage, r.contract.passed, r.contract.failed, r.contract.schema_ok], ['smoke', 'smoke', 2, 0, true])
    const origin = new URL(target).origin
    assert.deepEqual(r.screenshots.map((s) => s.group_key).sort(), [origin, `${origin}/broken`, `pixel|${origin}`, `pixel|${origin}/broken`].sort())
    assert.ok(r.screenshots.every((s) => s.thumbPath && /^[0-9a-f]{16}$/.test(s.phash) && s.width > 0))
    assert.equal(r.screenshots.find((s) => s.group_key === `${origin}/broken`).meta.parent, origin)
  }),
)

test('suites: signed-in journey, and a wrong password fails without showing it', { skip: noBrowser }, () =>
  site(async (target) => {
    const params = { suite: 'journey', app: 'moodle', devices: ['desktop'] }
    const good = await runQa(target, params, { identities: [{ label: 'student', username: 'u', password: 'Geheim-1' }] })
    assert.deepEqual([good.contract.passed, good.contract.failed], [2, 0])
    assert.ok(!good.raw.includes('Geheim-1'))
    // The given pages are photographed with the account, the rest of the site as a guest.
    const shots = await runQa(
      target,
      { ...params, urls: [`${target}my/`], capture: true, max_urls: 3, dims: [{ param: 'lang', values: ['de'] }] },
      { identities: [{ label: 'student', username: 'u', password: 'Geheim-1' }] },
    )
    assert.deepEqual(shots.screenshots.map((s) => new URL(s.page_url).pathname).sort(), ['/', '/broken', '/my/'])
    const bad = await runQa(target, params, { identities: [{ label: 'student', username: 'u', password: 'Falsch-1' }] })
    assert.deepEqual([bad.contract.passed, bad.contract.failed, bad.contract.findings[0].name], [0, 1, 'Login failed'])
    assert.ok(!bad.raw.includes('Falsch-1'))
  }),
)

test('suites: pages of an area, a server error fails, browser errors are findings only', { skip: noBrowser }, () =>
  site(async (target) => {
    const r = await runQa(target, { suite: 'scope', urls: [`${target}broken`, `${target}down`], capture: true })
    assert.deepEqual([r.contract.passed, r.contract.failed], [1, 1])
    const names = r.contract.findings.map((f) => f.name)
    for (const n of ['Uncaught JS error', 'HTTP 404', 'HTTP 503', `Test failed: reachable: ${target}down`]) assert.ok(names.includes(n), n)
    assert.deepEqual(
      r.screenshots.filter((s) => s.kind === 'page').map((s) => s.page_url),
      [`${target}broken`],
    )
  }),
)

test('suites: stopped, given pages keep what was checked and photographed', { skip: noBrowser }, () =>
  site(async (target) => {
    const urls = [target, `${target}broken`, `${target}my/`]
    const stopAt = (when) => {
      const stop = { stopped: false }
      let shots = 0
      stop.now = new Promise((resolve) => {
        stop.end = () => {
          stop.stopped = true
          resolve()
        }
      })
      return {
        stop,
        step: (name) => {
          if (name === 'shot' && ++shots === when) stop.end()
        },
      }
    }
    const late = await runQa(target, { suite: 'scope', urls, capture: true }, null, stopAt(2))
    assert.deepEqual(late.contract.kpis.crawl, { given: true, stopped: true })
    assert.equal(late.contract.checks.filter((c) => c.state !== 'skipped').length, 3)
    assert.ok(late.screenshots.length >= 1 && late.screenshots.length < 3, String(late.screenshots.length))
    // While the pages are still being opened: the report of the pages done so far.
    const early = stopAt(0)
    const slow = [target, `${target}slow`]
    onSlow = early.stop.end
    const part = await runQa(target, { suite: 'scope', urls: slow, capture: true }, null, early)
    assert.deepEqual([part.contract.passed, part.contract.failed, part.screenshots.length], [1, 0, 0])
    assert.deepEqual(
      part.contract.checks.map((c) => c.state),
      ['ok', 'skipped'],
    )
    const none = stopAt(0)
    none.stop.end()
    await assert.rejects(runQa(target, { suite: 'scope', urls: slow, capture: true }, null, none), /stopped before/)
  }),
)

test('suites: a site that goes into maintenance during the run does not pass', { skip: noBrowser }, () =>
  site(async (target) => {
    const r = await runQa(target, { suite: 'scope', urls: [`${target}broken`, `${target}flip`], roles: ['guest'], capture: true })
    assert.deepEqual([r.contract.passed, r.contract.failed, r.contract.kpis.pass_rate], [1, 1, 0.5])
    assert.ok(r.contract.findings.some((f) => f.name === 'Page answers with 503' && /maintenance/.test(f.detail)))
    assert.equal(r.contract.kpis.roles.pages.find((p) => p.url === `${target}flip`).states.guest, 'error')
    assert.deepEqual(
      r.contract.checks.map((c) => c.state),
      ['ok', 'failed'],
    )
    assert.deepEqual(
      r.screenshots.map((s) => s.page_url),
      [`${target}broken`],
    )
  }),
)

test('suites: a library spec still runs, with screenshots when asked', { skip: noBrowser }, () =>
  site(async (target) => {
    const spec =
      "import { test, expect } from '@playwright/test';\ntest('a', async ({ page }) => { await page.goto('/'); await expect(page.locator('h1')).toHaveText('home'); });"
    const r = await runQa(target, { spec, devices: ['desktop'], capture: true, max_urls: 1 })
    assert.deepEqual([r.contract.suite, r.contract.passed, r.contract.failed, r.screenshots.length], ['custom', 1, 0, 1])
  }),
)

test('suites: the picture of a failed test says on which page it was taken', { skip: noBrowser }, () =>
  site(async (target) => {
    const spec = "import { test, expect } from '@playwright/test';\ntest('a', async ({ page }) => { await page.goto('/broken'); expect(1).toBe(2); });"
    const r = await runQa(target, { spec, devices: ['desktop'] })
    assert.deepEqual(
      r.screenshots.map((s) => [s.group_key, s.page_url]),
      [['a', `${new URL(target).origin}/broken`]],
    )
    assert.match(r.contract.tool_meta.engine_version, /^\d+\./)
  }),
)

// Start page with links to /p/1 … /p/60, one of them broken, and an account behind a login form.
async function shop(fn) {
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x')
    const html = (body, code = 200, headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'text/html', ...headers })
      res.end(`<!doctype html><title>t</title>${body}`)
    }
    const signedIn = /sid=1/.test(req.headers.cookie || '')
    if (pathname === '/')
      html(
        `<h1>home</h1><a href="/logout">x</a><a href="/file.pdf">x</a><a href="/old/1">x</a><a href="/account">x</a>${Array.from({ length: 60 }, (_, i) => `<a href="/p/${i + 1}">p</a>`).join('')}`,
      )
    else if (pathname === '/login/' && req.method === 'POST') html('', 303, { Location: '/account', 'Set-Cookie': 'sid=1; Path=/' })
    else if (pathname === '/login/') html('<form method=post><button>go</button></form>')
    else if (pathname === '/account') signedIn ? html('<h1>account</h1><a href="/p/60">deep</a>') : html('', 303, { Location: '/login/' })
    else if (pathname === '/p/2') html('broken', 500)
    else if (pathname.startsWith('/p/')) html(`<h1>${pathname}</h1>`)
    else html('404', 404)
  })
  await new Promise((r) => {
    server.listen(0, '127.0.0.1', r)
  })
  try {
    await fn(`http://127.0.0.1:${server.address().port}/`)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

test('suites: a saved test photographs the pages it opened, then those the start page links to', { skip: noBrowser }, () =>
  shop(async (target) => {
    const spec = `import { test, expect } from '@playwright/test';
test('sign in', async ({ page }) => {
  await page.goto('/login/');
  await page.click('button');
  await expect(page.locator('h1')).toHaveText('account');
  await page.click('a');
  await expect(page.locator('h1')).toHaveText('/p/60');
});`
    const paths = (r) => r.screenshots.map((s) => s.page_url.slice(target.length - 1))
    const few = await runQa(target, { spec, devices: ['desktop'], capture: true, max_urls: 6, exclude: ['/old/*'] })
    assert.deepEqual([few.contract.passed, few.contract.failed, few.contract.kpis.pass_rate], [1, 0, 1], 'a broken page the test never opened does not fail it')
    assert.deepEqual(paths(few), ['/login/', '/account', '/p/60', '/', '/p/1'], '/p/2 is broken')
    assert.deepEqual(few.contract.kpis.pictures, { taken: 5, opened: 3, ended: 'limit', most: 6 })
    assert.ok(!few.raw.includes('sid'), 'the session stays in the run')
    // Without a session the account asks to sign in: no picture of the login page under its name.
    const guest = await runQa(target, {
      spec: spec.replace(/await page.click\('button'[^]*'\/p\/60'\);/, ''),
      devices: ['desktop'],
      capture: true,
      max_urls: 4,
    })
    assert.deepEqual(paths(guest), ['/login/', '/', '/old/1'])
    assert.deepEqual(guest.contract.kpis.pictures, { taken: 3, opened: 1, gated: 1, ended: 'limit', most: 4 })
    const off = await runQa(target, { spec, devices: ['desktop'] })
    assert.deepEqual([off.contract.passed, off.screenshots.length, off.contract.kpis], [1, 0, undefined])
  }),
)

test('suites: 50 pages are photographed, and the time ends the run in between', { skip: noBrowser }, () =>
  shop(async (target) => {
    const spec = "import { test } from '@playwright/test';\ntest('a', async ({ page }) => { await page.goto('/'); });"
    const r = await runQa(target, { spec, devices: ['desktop'], capture: true, max_urls: 50, limit_s: 300 })
    assert.deepEqual([r.screenshots.length, r.contract.kpis.pictures.ended], [48, 'limit'], 'the account and the broken page are left out')
    const late = await runQa(target, { spec, devices: ['desktop'], capture: true, max_urls: 50, limit_s: 46 })
    assert.ok(late.screenshots.length > 0 && late.screenshots.length < 48, `${late.screenshots.length} pictures`)
    assert.deepEqual([late.contract.passed, late.contract.kpis.pictures.ended], [1, 'time'])
  }),
)

test('capture: when the pictures get too large, the finished ones stay and each device gets its share', { skip: noBrowser }, () =>
  shop(async (target) => {
    const outDir = mkdtempSync(join(tmpdir(), 'shots-'))
    try {
      const ended = new Set()
      const budget = { shots: 0, bytes: MAX_TOTAL_BYTES - 20_000 }
      const shots = await capture({
        target,
        deviceKeys: ['desktop', 'pixel'],
        maxUrls: 50,
        deadline: Date.now() + 60_000,
        outDir,
        log: () => {},
        budget,
        ended,
      })
      assert.deepEqual([...ended], ['size'])
      assert.deepEqual([...new Set(shots.map((x) => x.meta.device))], ['desktop', 'pixel'])
      assert.ok(shots.length < 20, `${shots.length} pictures`)
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  }),
)

test('roles: each named role signs in, a guest does not, and nobody else is known', () => {
  const ok = (p) => qa.validate(p, job(p))
  const urls = [`${U}course/view.php?id=2`]
  assert.equal(ok({ suite: 'scope', urls, roles: ['guest', 'student', 'trainer'] }), '')
  for (const roles of [['admin'], [], ['guest', 'guest'], 'student', [null]]) assert.notEqual(ok({ suite: 'scope', urls, roles }), '', JSON.stringify(roles))
  const sessions = [
    { label: 'trainer', state: '2' },
    { label: 'student', state: '1' },
  ]
  assert.deepEqual(roleSessions(['guest', 'student', 'trainer'], sessions), [{ label: 'guest' }, sessions[1], sessions[0]])
  assert.throws(() => roleSessions(['guest', 'student'], []), /no login for the role student/)
  const [guest, student] = projectsOf(['desktop'], roleSessions(['guest', 'student'], sessions))
  assert.deepEqual([guest.name, 'storageState' in guest.use, student.name, student.use.storageState], ['desktop·guest', false, 'desktop·student', '1'])
})

// The real suite against a small site: the session cookie names the role.
test('roles: what each role gets to see, page by page', { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const server = createServer((req, res) => {
    const role = /role=(\w+)/.exec(req.headers.cookie || '')?.[1] || 'guest'
    if (req.url === '/otl' && req.method === 'POST') {
      let body = ''
      req.on('data', (d) => {
        body += d
      })
      req.on('end', () => {
        res.writeHead(200, { 'Set-Cookie': `role=${new URLSearchParams(body).get('token')}; Path=/` })
        res.end('ok')
      })
      return
    }
    const page = req.url.split('?')[0]
    if (page === '/course' && role === 'guest') {
      res.writeHead(303, { Location: '/login/index.php' })
      res.end()
      return
    }
    const code = page === '/grades' && role !== 'trainer' ? 403 : page === '/broken' ? 500 : 200
    res.writeHead(code, { 'Content-Type': 'text/html' })
    res.end(`<title>x</title>${page === '/grades' ? '<script>console.error("late")</script>' : ''}`)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const origin = `http://127.0.0.1:${server.address().port}`
  const workdir = mkdtempSync(join(tmpdir(), 'roles-'))
  const outDir = join(workdir, 'out')
  mkdirSync(outDir)
  t.after(() => rmSync(workdir, { recursive: true, force: true }))
  const urls = ['/course', '/grades', '/broken'].map((p) => origin + p)
  await qa.run({
    workdir,
    outDir,
    log: () => {},
    job: {
      target_url: origin + '/',
      params: { suite: 'scope', urls, max_urls: 3, roles: ['guest', 'student', 'trainer'] },
      identity: { identities: ['student', 'trainer'].map((label) => ({ label, otl_token: label, otl_endpoint: `${origin}/otl` })) },
    },
  })
  const { kpis } = JSON.parse(readFileSync(join(outDir, 'result.json'), 'utf8'))
  assert.deepEqual(
    kpis.roles.pages.map((p) => [p.url.slice(origin.length), p.states]),
    [
      ['/course', { guest: 'closed', student: 'open', trainer: 'open' }],
      ['/grades', { guest: 'closed', student: 'closed', trainer: 'open' }],
      ['/broken', { guest: 'error', student: 'error', trainer: 'error' }],
    ],
  )
  assert.equal(kpis.roles.pages[1].findings.trainer, 1)
  // The live log names page and role of every test, and what failed.
  const steps = readFileSync(join(outDir, 'live.ndjson'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  assert.deepEqual(steps[0], { step: 'page', page: urls[0], device: 'desktop', role: 'guest', i: 1, of: 9 })
  assert.equal(steps.filter((s) => s.step === 'failed' && s.page === urls[2]).length, 3)

  // One role: the same table, so that a run says which pages it opened.
  const one = join(workdir, 'one')
  mkdirSync(join(one, 'out'), { recursive: true })
  await qa.run({
    workdir: one,
    outDir: join(one, 'out'),
    log: () => {},
    job: {
      target_url: origin + '/',
      params: { suite: 'scope', urls: urls.slice(0, 2), max_urls: 2, roles: ['student'] },
      identity: { identities: [{ label: 'student', otl_token: 'student', otl_endpoint: `${origin}/otl` }] },
    },
  })
  const { kpis: single } = JSON.parse(readFileSync(join(one, 'out', 'result.json'), 'utf8'))
  assert.deepEqual([single.roles.labels, single.roles.pages.map((p) => p.states)], [['student'], [{ student: 'open' }, { student: 'closed' }]])
})

// A saved test runs once per chosen role or account: signed in beforehand, or with the account filled into its own login steps.
test('saved test: one run per identity', { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => {
      body += d
    })
    req.on('end', () => {
      const sent = new URLSearchParams(body)
      const user = sent.get('token') || (sent.get('password') === `pw-${sent.get('username')}` ? sent.get('username') : '')
      if (req.method === 'POST') {
        res.writeHead(user ? 303 : 200, user ? { 'Set-Cookie': `role=${user}; Path=/`, Location: '/my/' } : {})
        res.end()
        return
      }
      const who = /role=(\w+)/.exec(req.headers.cookie || '')?.[1] || 'guest'
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(
        req.url.startsWith('/login/')
          ? '<form method="post"><input id="username" name="username"><input id="password" name="password"><button id="loginbtn">x</button></form>'
          : `<h1>${who}</h1>`,
      )
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${server.address().port}`
  const base = mkdtempSync(join(tmpdir(), 'people-'))
  t.after(() => {
    server.close()
    rmSync(base, { recursive: true, force: true })
  })
  let n = 0
  const run = async (body, identities, devices = []) => {
    const workdir = join(base, String(n++))
    mkdirSync(join(workdir, 'out'), { recursive: true })
    const spec = `import { test, expect } from '@playwright/test';\ntest('who', async ({ page }) => { ${body} });`
    await qa.run({
      workdir,
      outDir: join(workdir, 'out'),
      log: () => {},
      job: { target_url: origin + '/', params: { spec, devices }, identity: { identities } },
    })
    return readFileSync(join(workdir, 'out', 'result.json'), 'utf8')
  }
  const role = (label) => ({ label, otl_token: label, otl_endpoint: `${origin}/otl` })
  const account = (label) => ({ label, username: label, password: `pw-${label}`, target_app: 'moodle' })
  const states = (json) => JSON.parse(json).checks.map((c) => [c.role, c.device, c.state])

  const isTrainer = "await page.goto('/'); await expect(page.locator('h1')).toHaveText('trainer', { timeout: 1000 });"
  assert.deepEqual(states(await run(isTrainer, [role('student'), role('trainer'), account('anna')])), [
    ['student', 'desktop', 'failed'],
    ['trainer', 'desktop', 'ok'],
    ['anna', 'desktop', 'failed'],
  ])
  assert.deepEqual(states(await run(isTrainer, [role('trainer')], ['desktop', 'pixel'])), [
    ['', 'desktop', 'ok'],
    ['', 'pixel', 'ok'],
  ])

  const login =
    "await page.goto('/login/index.php'); await page.fill('#username', '{{username}}'); await page.fill('#password', '{{password}}'); await page.click('#loginbtn'); await expect(page.locator('h1')).toHaveText('anna', { timeout: 1000 });"
  const own = await run(login, [account('anna'), account('ben')])
  assert.deepEqual(states(own), [
    ['anna', 'desktop', 'ok'],
    ['ben', 'desktop', 'failed'],
  ])
  assert.ok(!own.includes('pw-'))

  // Nobody is tested as a guest instead.
  for (const [body, people] of [
    [isTrainer, [role('trainer'), { label: 'student' }]],
    [login, [account('anna'), role('student')]],
  ]) {
    const refused = JSON.parse(await run(body, people))
    assert.deepEqual([refused.suite, refused.stage, refused.passed, refused.failed, refused.findings[0].name], ['custom', 'qa', 0, 1, 'Login failed'])
    assert.match(refused.findings[0].detail, /student/)
  }
})

// A session left open stays valid on the website for hours, so a run ends its own, and only those.
test('signOut: ends the saved sessions of Moodle and WordPress', { timeout: 30_000 }, async (t) => {
  const ended = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    const sid = /=(\w+)/.exec(req.headers.cookie || '')?.[1]
    if (url.pathname === '/login/logout.php') {
      if (url.searchParams.get('sesskey') === `key${sid}`) ended.push(sid)
      return res.end(`<form><input type="hidden" name="sesskey" value="key${sid}"></form>`)
    }
    if (url.searchParams.get('action') !== 'logout') return res.end('')
    if (url.searchParams.get('_wpnonce') === 'abc123') ended.push(sid)
    res.end('<a href="/wp-login.php?action=logout&amp;_wpnonce=abc123">log out</a>')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const dir = mkdtempSync(join(tmpdir(), 'signout-'))
  t.after(() => {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const cookie = (name, value) => ({ name, value, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' })
  const save = (i, ...cookies) => writeFileSync(join(dir, `session-${i}.json`), JSON.stringify({ cookies, origins: [] }))
  save(0, cookie('MoodleSessionx', 'm1'))
  save(1, cookie('wordpress_logged_in_x', 'w1'))
  save(2, cookie('other', 'o1'))
  const target = `http://127.0.0.1:${server.address().port}/`
  await signOut(target, dir)
  assert.deepEqual(ended.sort(), ['m1', 'w1'])
  // A website that is gone does not fail the run.
  const logged = []
  await signOut('http://127.0.0.1:1/', dir, (m) => logged.push(m))
  assert.equal(logged.length, 2)
})
