// The crawl while signed in and accessibility per role, against a small site. The browser part needs Chromium.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { isAction, isPersonal, isVariantOrFile, mayRequest } from '../lib/explore.mjs'
import a11y from '../modules/a11y.mjs'
import qa from '../modules/qa.mjs'
import { gotoPatiently } from '../lib/patience.mjs'

const U = 'https://moodle.example.com'
const noBrowser = !existsSync(chromium.executablePath()) && 'no Chromium'

test('explore: links that end the session or change something are left out', () => {
  for (const p of [
    '/login/logout.php',
    '/login/logout.php?sesskey=a',
    '/course/view.php?id=2&sesskey=abc',
    '/user/profile.php?id=5&amp;addcontact=5&amp;sesskey=abc',
    '/user/profile.php?id=5&amp;amp;sesskey=abc',
    '/user/profile.php?id=5&amp%3Bsesskey=abc',
    '/mod/page/view.php?id=5&amp;action=approve',
    '/mod/page/view.php?id=5&returnurl=%2Fx.php%3Fsesskey%3Dabc',
    '/wp-login.php?action=logout&_wpnonce=1',
    '/mod/forum/post.php?delete=4',
    '/mod/forum/post.php?de%6Cete=4',
    '/x?my_nonce=1',
    '/shop/?add-to-cart=9',
    '/wp-admin/post.php?post=1',
    '/admin/index.php',
    '/mod/assign/view.php?id=1&action=editsubmission',
    '/mod/quiz/attempt.php?attempt=1',
    '/mod/forum/markposts.php?f=1',
    '/enrol/self/unenrolself.php?enrolid=1',
    '/ABMELDEN',
    '/konto/l%C3%B6schen',
    '/x?confirm=1',
    '/course/switchrole.php?id=1',
    '/mod/lti/launch.php?id=2',
  ])
    assert.equal(isAction(U + p), true, p)
  for (const p of [
    '/',
    '/my/',
    '/course/view.php?id=2',
    '/mod/forum/discuss.php?d=3',
    '/mod/assign/view.php?id=1&action=grading',
    '/user/profile.php',
    '/blog/presets/',
    '/%E0%A4%A',
  ]) {
    assert.equal(isAction(U + p), false, p)
  }
  for (const p of ['/pluginfile.php/1/a.pdf', '/a.zip', '/?lang=de', '/calendar/view.php?view=month&time=1']) assert.equal(isVariantOrFile(U + p), true, p)
  assert.equal(isVariantOrFile(`${U}/course/view.php?id=2`), false)
})

test('explore: pages about people get no picture', () => {
  for (const p of [
    '/user/index.php?id=2',
    '/user/profile.php?id=5',
    '/user/view.php?id=5&course=2',
    '/user/edit.php',
    '/grade/report/grader/index.php?id=2',
    '/report/log/index.php?id=2',
    '/moodle/user/index.php?id=2',
    '/message/index.php',
    '/enrol/users.php?id=2',
    '/mod/quiz/report.php?id=3',
    '/mod/quiz/review.php?attempt=1',
    '/mod/assign/view.php?id=1&action=grading',
    '/mod/forum/user.php?id=3',
    '/%75ser/index.php?id=2',
    '/mod/feedback/show_entries.php?id=1',
    '/mod/data/view.php?d=1&userid=4',
  ])
    assert.equal(isPersonal(U + p), true, p)
  for (const p of [
    '/',
    '/my/',
    '/course/view.php?id=2',
    '/mod/assign/view.php?id=1',
    '/mod/forum/discuss.php?d=3',
    '/mod/page/view.php?id=4',
    '/local/reports/index.php',
    '/users-guide/',
  ]) {
    assert.equal(isPersonal(U + p), false, p)
  }
})

test('patience: waits for a website that is down, tries a broken page twice', async () => {
  const run = async (answers, home, ms = 100) => {
    let opened = 0
    const page = {
      goto: async () => {
        const code = answers[Math.min(opened++, answers.length - 1)]
        return { status: () => code }
      },
      request: {
        get: async () => {
          const code = home.length > 1 ? home.shift() : home[0]
          return { status: () => code }
        },
      },
    }
    const patience = { ms, wait: 10 }
    const resp = await gotoPatiently(page, 'x', { home: 'y', patience, deadline: Date.now() + 5000 })
    return [resp.status(), opened, patience.ms]
  }
  assert.deepEqual(await run([200], [200]), [200, 1, 100])
  assert.deepEqual(await run([404], [200]), [404, 1, 100])
  assert.deepEqual(await run([500], [200]), [500, 2, 100])
  assert.deepEqual(await run([503, 200], [503, 503, 200]), [200, 2, 80])
  assert.deepEqual(await run([503], [503], 25), [503, 1, 5])
})

test('explore: only requests that read leave the browser', () => {
  const ask = (method, path, type = 'fetch', body = null) =>
    mayRequest({ method: () => method, url: () => U + path, resourceType: () => type, postData: () => body })
  const ajax = (...names) =>
    ask('POST', '/lib/ajax/service.php?sesskey=x', 'xhr', JSON.stringify(names.map((methodname, index) => ({ index, methodname, args: {} }))))
  assert.equal(ask('GET', '/my/', 'document'), true)
  assert.equal(ask('GET', '/login/logout.php', 'document'), false)
  assert.equal(ask('POST', '/my/', 'document'), false)
  assert.equal(ask('POST', '/lib/ajax/service.php', 'xhr', 'broken'), false)
  assert.equal(ajax('core_course_get_enrolled_courses_by_timeline_classification'), true)
  assert.equal(ajax('core_course_get_contents', 'core_user_set_user_preferences'), false)
  assert.equal(ajax('core_message_delete_message'), false)
  assert.equal(ajax(), false)
  assert.equal(ask('POST', '/lib/ajax/service-nologin.php?info=x', 'xhr', '[{"index":0,"methodname":"core_get_string","args":{}}]'), true)
  assert.equal(ask('POST', '/repository/draftfiles_ajax.php?action=list', 'xhr', 'itemid=1'), true)
  assert.equal(ask('POST', '/repository/draftfiles_ajax.php?action=delete', 'xhr', 'itemid=1'), false)
  assert.equal(ask('POST', '/repository/draftfiles_ajax.php?action=list', 'xhr', 'itemid=1&action=delete'), false)
})

test('explore: params', () => {
  const urls = [`${U}/course/view.php?id=2`]
  const crawl = (p) => qa.validate(p, { target_url: `${U}/`, params: p })
  assert.equal(crawl({ suite: 'scope', urls, crawl: true, app: 'moodle' }), '')
  assert.notEqual(crawl({ suite: 'smoke', crawl: true }), '')
  assert.notEqual(crawl({ suite: 'scope', urls, crawl: 'yes' }), '')
  const access = (p) => a11y.validate(p, { target_url: `${U}/`, params: p })
  assert.equal(access({ urls, roles: ['guest', 'student'], limit_s: 600 }), '')
  assert.equal(access({ urls, app: 'wordpress' }), '')
  for (const bad of [{ urls, roles: ['admin'] }, { roles: ['guest'] }, { urls, app: 'joomla' }, { limit_s: 1 }])
    assert.notEqual(access(bad), '', JSON.stringify(bad))
})

// Writes are recorded: a run that causes one failed its purpose.
async function site(t, account = {}) {
  const writes = []
  const opened = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    const role = /role=(\w+)/.exec(req.headers.cookie || '')?.[1] || 'guest'
    opened.push(`${role} ${url.pathname}`)
    const send = (code, body = '', headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'text/html', ...headers })
      res.end(body)
    }
    let body = ''
    req
      .on('data', (d) => {
        body += d
      })
      .on('end', () => {
        if (url.pathname === '/otl') return send(200, 'ok', { 'Set-Cookie': `role=${new URLSearchParams(body).get('token')}; Path=/` })
        if (url.pathname === '/login/index.php') {
          return req.method === 'POST'
            ? send(303, '', { Location: '/my/', 'Set-Cookie': 'role=student; Path=/' })
            : send(200, '<form method=post><input id=username name=username><input id=password name=password><button id=loginbtn>go</button></form>')
        }
        if (url.pathname === '/rights') return send(account.code || 200, JSON.stringify(account.answer ?? { v: 1, signed_in: role !== 'guest', admin: false }))
        if (req.method !== 'GET' || url.pathname === '/logout' || url.searchParams.has('delete')) {
          writes.push(req.url)
          return send(200)
        }
        if (role === 'guest' && url.pathname !== '/') return send(303, '', { Location: '/login/index.php' })
        const pages = {
          '/': 'home <a href="/my/">my</a>',
          '/my/': '<a href="/course">c</a><a href="/user/index.php?id=2">people</a><a href="/logout">bye</a>',
          '/course':
            '<a href="/page">p</a><a href="/gone">g</a><a href="/x?delete=1">d</a><a href="https://other.example.com/">o</a><script>fetch("/save",{method:"POST"});navigator.sendBeacon("/save")</script>',
          '/page': '<a href="/deep">deep</a><img src="/a.png">',
          '/deep': 'end',
          '/grades': '<img src="/b.png"><a href="/hidden">h</a>',
          '/hidden': 'x',
        }
        if (url.pathname === '/hidden' && role !== 'trainer') return send(404) // as Moodle does
        if (url.pathname === '/grades' && role !== 'trainer') return send(403)
        return url.pathname in pages
          ? send(200, `<!doctype html><html lang=en><title>T ${url.pathname}</title><main><h1>x</h1>${pages[url.pathname]}</main>`)
          : send(404)
      })
  })
  await new Promise((r) => {
    server.listen(0, '127.0.0.1', r)
  })
  t.after(() => server.close())
  return { origin: `http://127.0.0.1:${server.address().port}`, writes, opened }
}

async function runModule(module, job) {
  const workdir = mkdtempSync(join(tmpdir(), 'explore-'))
  const outDir = join(workdir, 'out')
  mkdirSync(outDir)
  try {
    const steps = []
    await module.run({ job, workdir, outDir, log: () => {}, step: (step, about) => steps.push({ step, ...about }) })
    return { ...JSON.parse(readFileSync(join(outDir, 'result.json'), 'utf8')), steps }
  } finally {
    rmSync(workdir, { recursive: true, force: true })
  }
}

const testRoles = (origin) => ({ identities: ['student', 'trainer'].map((label) => ({ label, otl_token: label, otl_endpoint: `${origin}/otl` })) })
const states = (origin, r) => Object.fromEntries(r.kpis.roles.pages.map((p) => [p.url.slice(origin.length), p.states]))

test('crawl of an area: per role, one step beyond its pages, and nothing is changed', { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const { origin, writes } = await site(t)
  const r = await runModule(qa, {
    target_url: `${origin}/`,
    identity: testRoles(origin),
    params: { suite: 'scope', crawl: true, urls: [`${origin}/course`, `${origin}/grades`], roles: ['guest', 'student', 'trainer'], limit_s: 300 },
  })
  assert.deepEqual(states(origin, r), {
    // /deep is linked from a page outside the area
    '/course': { guest: 'closed', student: 'open', trainer: 'open' },
    '/grades': { guest: 'closed', student: 'closed', trainer: 'open' },
    '/hidden': { guest: 'closed', student: 'closed', trainer: 'open' },
    '/page': { guest: 'closed', student: 'open', trainer: 'open' },
    '/gone': { guest: 'closed', student: 'error', trainer: 'error' },
  })
  assert.deepEqual(
    r.findings.map((f) => [f.name, f.reference]),
    [['Page answers with 404', `${origin}/course`]],
  )
  assert.deepEqual([r.kpis.crawl, r.failed, writes], [{ truncated: false, skipped: 1, excluded: 0 }, 0, []])
})

test('crawl with a stored account: everything it reaches, up to the limit', { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const { origin, writes } = await site(t)
  const job = (max) => ({
    target_url: `${origin}/`,
    params: { suite: 'scope', crawl: true, app: 'moodle', urls: [`${origin}/`], max_urls: max, limit_s: 300 },
    identity: { identities: [{ label: 'tester', username: 'u', password: 'Geheim-1', rights_endpoint: `${origin}/rights` }] },
  })
  const r = await runModule(qa, job(50))
  assert.deepEqual(Object.keys(states(origin, r)), ['/', '/my/', '/course', '/user/index.php?id=2', '/page', '/gone', '/deep'])
  assert.deepEqual([r.kpis.roles.labels, r.kpis.crawl.skipped, writes], [['account'], 2, []])
  assert.ok(!JSON.stringify(r).includes('Geheim-1'))
  const short = await runModule(qa, job(2))
  assert.deepEqual([short.kpis.roles.pages.length, short.kpis.crawl.truncated], [2, true])
})

test('all pages of a role or account: the whole site with a picture of each page, and nothing is changed', { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const { origin, writes } = await site(t)
  const all = (more) => ({ target_url: `${origin}/`, params: { suite: 'scope', crawl: true, shots: true, urls: [`${origin}/`], limit_s: 300, ...more } })
  assert.notEqual(qa.validate(all({ roles: ['guest', 'student'] }).params, { target_url: 'https://app.example.com/' }), '')
  const shown = (r) => r._screenshots.map((s) => s.group_key.slice(origin.length))
  const trainer = await runModule(qa, { ...all({ roles: ['trainer'] }), identity: testRoles(origin) })
  assert.deepEqual(shown(trainer), ['#trainer', '/my#trainer', '/course#trainer', '/page#trainer', '/deep#trainer']) // /gone has no picture
  assert.equal(trainer._screenshots[2].meta.parent, `${origin}/my#trainer`)
  assert.deepEqual(trainer.kpis.crawl, { truncated: false, skipped: 2, excluded: 0, as: 'trainer', shots: 5, personal: 1 })
  const student = await runModule(qa, { ...all({ roles: ['student'] }), identity: testRoles(origin) })
  assert.equal(shown(student)[2], '/course')
  const account = await runModule(qa, {
    ...all({ app: 'moodle' }),
    identity: { identities: [{ label: 'tester', username: 'u', password: 'Geheim-1', rights_endpoint: `${origin}/rights` }] },
  })
  assert.equal(shown(account)[1], '/my#@tester')
  assert.deepEqual([account.kpis.crawl.as, account.kpis.roles.labels, account.kpis.crawl.shots, writes], ['tester', ['account'], 5, []])
})

test('crawl with a stored account: no clear no to administrator rights, no crawl', { skip: noBrowser, timeout: 120_000 }, async (t) => {
  for (const [account, endpoint, text] of [
    [{ answer: { v: 1, signed_in: true, admin: true } }, '/rights', /administrator rights/],
    [{ code: 404 }, '/rights', /did not confirm/],
    [{ answer: { v: 1, signed_in: false, admin: false } }, '/rights', /did not confirm/],
    [{ answer: { v: 1, signed_in: true, admin: 'no' } }, '/rights', /did not confirm/],
    [{}, null, /not paired/],
  ]) {
    const { origin, opened } = await site(t, account)
    const r = await runModule(qa, {
      target_url: `${origin}/`,
      params: { suite: 'scope', crawl: true, app: 'moodle', urls: [`${origin}/course`], limit_s: 300 },
      identity: { identities: [{ label: 'tester', username: 'u', password: 'Geheim-1', ...(endpoint ? { rights_endpoint: origin + endpoint } : {}) }] },
    })
    assert.equal(r.findings[0].name, 'Crawl not started')
    assert.match(r.findings[0].detail, text)
    assert.ok(!opened.some((o) => o.endsWith(' /course')), text)
  }
})

test('accessibility: per role, and entered pages with an account', { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const { origin } = await site(t)
  const urls = [`${origin}/page`, `${origin}/grades`]
  const r = await runModule(a11y, { target_url: `${origin}/`, params: { urls, roles: ['guest', 'student', 'trainer'] }, identity: testRoles(origin) })
  assert.deepEqual(
    r.kpis.roles.pages.map((p) => [p.url.slice(origin.length), p.states, p.findings]),
    [
      ['/page', { guest: 'closed', student: 'open', trainer: 'open' }, { student: 1, trainer: 1 }],
      ['/grades', { guest: 'closed', student: 'closed', trainer: 'open' }, { trainer: 1 }],
    ],
  )
  assert.deepEqual(
    r.steps.map((s) => [s.step, s.role, s.page?.slice(origin.length), s.i]),
    [
      ['login', 'student', undefined, undefined],
      ['login', 'trainer', undefined, undefined],
      ['page', 'guest', '/page', 1],
      ['closed', 'guest', '/page', undefined],
      ['page', 'student', '/page', 1],
      ['page', 'trainer', '/page', 1],
      ['page', 'guest', '/grades', 2],
      ['closed', 'guest', '/grades', undefined],
      ['page', 'student', '/grades', 2],
      ['closed', 'student', '/grades', undefined],
      ['page', 'trainer', '/grades', 2],
    ],
  )
  assert.deepEqual(
    r.findings.map((f) => f.url.slice(origin.length)),
    ['/page', '/grades'],
  )

  const login = { identities: [{ label: 'tester', username: 'u', password: 'Geheim-1' }] }
  const one = await runModule(a11y, { target_url: `${origin}/`, params: { urls: [urls[0]], app: 'moodle' }, identity: login })
  assert.deepEqual([one.findings.map((f) => f.url.slice(origin.length)), one.passed, 'kpis' in one], [['/page'], 1, false])
  const locked = await runModule(a11y, { target_url: `${origin}/`, params: { urls: [urls[1]], app: 'moodle' }, identity: login })
  assert.equal(locked.findings.at(-1).name, 'The account cannot open the entered pages')
  assert.equal(locked.failed, 1)

  // A failed login says so, and the public page is checked all the same.
  const noLogin = await runModule(a11y, { target_url: `${origin}/`, params: { urls: [urls[0]], roles: ['student'] }, identity: { identities: [] } })
  assert.deepEqual([noLogin.findings.map((f) => f.name), noLogin.passed, noLogin.failed, noLogin.schema_ok], [['Login failed'], 0, 1, true])
  const wrong = await runModule(a11y, { target_url: `${origin}/`, params: { urls: [urls[0]], app: 'wordpress' }, identity: login })
  assert.deepEqual([wrong.findings[0].name, wrong.findings.some((f) => f.url === urls[0]), wrong.passed], ['Login failed', false, 1])
  assert.ok(!JSON.stringify(wrong).includes('Geheim'))
})
