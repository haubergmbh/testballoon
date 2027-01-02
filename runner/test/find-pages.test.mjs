// Pages found by following links. The browser part needs Chromium.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { findPages, kindOf, linkOf, perKind } from '../lib/find-pages.mjs'
import { excluder } from '../lib/page-rules.mjs'
import a11y from '../modules/a11y.mjs'
import lighthouse from '../modules/lighthouse.mjs'
import { runModule as runJob } from '../src/jobs.mjs'

const U = 'https://a.example'
const noBrowser = !existsSync(chromium.executablePath()) && 'no Chromium'

test('excluded: paths with stars, the folder itself included, no regular expressions', () => {
  const hit = (pattern, path) => excluder([pattern])(U + path)
  for (const [p, path] of [
    ['/old/*', '/old/a/b?x=1'],
    ['/old/*', '/old'],
    ['/old/*', '/old/'],
    ['/old', '/old/'],
    ['*/print', '/a/print'],
    ['/a*c', '/abc'],
    ['/*/old/*', '/de/old/x'],
    ['/shop?*sort=*', '/shop?a=1&sort=up'],
    ['/Old/*', '/old/x'],
    ['/über/*', '/%C3%BCber/uns'],
  ])
    assert.ok(hit(p, path), `${p} ${path}`)
  for (const [p, path] of [
    ['/old/*', '/older'],
    ['/old/*', '/new/old/a'],
    ['/old', '/old/a'],
    ['/a.c', '/abc'],
    ['/ab*bc', '/abc'],
    ['/shop?x=1', '/shop'],
  ])
    assert.ok(!hit(p, path), `${p} ${path}`)
  const start = Date.now()
  hit('/' + '*a'.repeat(99), '/' + 'a'.repeat(5000) + 'b')
  assert.ok(Date.now() - start < 200)
})

test('kinds: the same folder or script is one kind, a menu below a language is not', () => {
  const same = (a, b) => kindOf(U + a) === kindOf(U + b)
  for (const [a, b] of [
    ['/blog/a', '/blog/b/'],
    ['/2026/12/x', '/2025/01/y'],
    ['/course/view.php?id=2', '/course/view.php?id=3'],
    ['/de/blog/a', '/de/blog/b'],
  ])
    assert.ok(same(a, b), a)
  for (const [a, b] of [
    ['/kontakt', '/team'],
    ['/de/kontakt', '/en/contact'],
    ['/blog', '/blog/a'],
    ['/a.php?id=1', '/b.php?id=1'],
  ])
    assert.ok(!same(a, b), a)
})

test('links: only pages of the same site, without tracking, files and actions', () => {
  assert.equal(linkOf(`${U}/a?utm_source=x&id=2#top`, U), `${U}/a?id=2`)
  assert.equal(linkOf('http://a.example/a', U), `${U}/a`)
  for (const bad of [
    'https://b.example/',
    'https://www.a.example/',
    `${U}/a.pdf`,
    `${U}/logout`,
    `${U}/login/index.php`,
    `${U}/de/forgot_password`,
    `${U}/wp-login.php`,
    `${U}/register`,
    'mailto:a@a.example',
    'javascript:void(0)',
    'https://u:p@a.example/',
    '',
  ])
    assert.equal(linkOf(bad, U), '', bad)
})

async function site(t) {
  const opened = []
  let failed = false
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x')
    opened.push(pathname)
    const send = (code, body, headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'text/html', ...headers })
      res.end(body)
    }
    const links = (list) => list.map((l) => `<a href="${l}">${l}</a>`).join(' ')
    const pages = {
      '/':
        links([
          '/about',
          '/about/',
          '/moved',
          '/gone',
          '/private',
          '/file.pdf',
          '/logout',
          'https://other.example.com/',
          '/blog/1a',
          '/blog/2a',
          '/blog/3a',
          '/blog/4a',
          '/blog/5a',
        ]) + '<script>document.body.insertAdjacentHTML("beforeend", "<a href=/menu>menu</a>")</script>',
      '/about': links(['/deep']),
      '/menu': 'menu',
      '/deep': 'end',
      '/shaky': links(['/menu']),
      '/login/': 'sign in',
    }
    if (pathname === '/shaky' && !failed) {
      failed = true
      return req.socket.destroy()
    }
    if (pathname === '/moved') return send(302, '', { Location: '/about' })
    if (pathname === '/private') return send(302, '', { Location: '/login/' })
    const body = pages[pathname] ?? (pathname.startsWith('/blog/') ? 'post' : null)
    return body === null
      ? send(404, 'gone')
      : send(200, `<!doctype html><html lang=en><title>T ${pathname}</title><meta name=viewport content="width=device-width"><main><h1>x</h1>${body}</main>`)
  })
  await new Promise((r) => {
    server.listen(0, '127.0.0.1', r)
  })
  t.after(() => server.close())
  return { origin: `http://127.0.0.1:${server.address().port}`, opened }
}

test('find: menu first, three of a kind, no dead, closed or repeated pages', { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const { origin, opened } = await site(t)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const find = async (most, given = [`${origin}/`], more = {}) => {
    const r = await findPages({ browser, given, most, log: () => {}, pauseMs: 0, ...more })
    const { unopened, ...rest } = r
    left = unopened
    return { ...rest, urls: r.urls.map((u) => u.slice(origin.length)) }
  }
  let left
  assert.deepEqual(await find(20), { urls: ['/about', '/blog/1a', '/blog/2a', '/blog/3a', '/menu', '/deep'], similar: 2, excluded: 0, more: false })
  assert.deepEqual(left, {
    closed: 1,
    error: 1,
    links: [
      { url: `${origin}/gone`, state: 'error', status: 404 },
      { url: `${origin}/private`, state: 'closed' },
    ],
  })
  assert.deepEqual(await find(3), { urls: ['/about', '/blog/1a'], similar: 0, excluded: 0, more: true })
  assert.deepEqual((await find(3, [`${origin}/`, `${origin}/about`])).urls, ['/blog/1a'])
  assert.deepEqual((await find(9, [`${origin}/moved`])).urls, ['/deep']) // the page behind the redirect is not checked twice
  assert.deepEqual((await find(9, [`${origin}/shaky`])).urls, ['/menu']) // the first connection is lost
  assert.deepEqual((await find(20, undefined, { depth: 1 })).urls, ['/about', '/blog/1a', '/blog/2a', '/blog/3a', '/menu'])
  assert.deepEqual(await find(20, undefined, { exclude: ['/blog/*', '/about'] }), { urls: ['/menu'], similar: 0, excluded: 6, more: false })
  assert.deepEqual([perKind(10), perKind(30), perKind(200)], [3, 3, 20])
  assert.deepEqual((await find(9, undefined, { stop: { stopped: true } })).urls, [])
  assert.ok(!opened.includes('/logout') && !opened.includes('/file.pdf'))
  opened.length = 0
  assert.deepEqual(await find(1), { urls: [], similar: 0, excluded: 0, more: false })
  assert.deepEqual((await find(9, [`${origin}/`], { deadline: 0 })).urls, [])
  assert.deepEqual(opened, [])
})

async function runModule(module, job) {
  const workdir = mkdtempSync(join(tmpdir(), 'find-'))
  const outDir = join(workdir, 'out')
  mkdirSync(outDir)
  try {
    await module.run({ job, workdir, outDir, log: () => {} })
    return JSON.parse(readFileSync(join(outDir, 'result.json'), 'utf8'))
  } finally {
    rmSync(workdir, { recursive: true, force: true })
  }
}

test('params: number of pages and time', () => {
  for (const module of [a11y, lighthouse]) {
    const check = (p) => module.validate(p, { target_url: `${U}/`, params: p })
    assert.equal(check({ max_urls: 500, limit_s: 900, max_depth: 2, exclude: ['/old/*'] }), '')
    for (const bad of [{ max_urls: 0 }, { max_urls: 501 }, { max_urls: '5' }, { limit_s: 5 }, { max_depth: 0 }, { exclude: ['old'] }, { exclude: '/old' }])
      assert.notEqual(check(bad), '', JSON.stringify(bad))
  }
})

test('accessibility: checks the pages it found and says how many it left out', { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const { origin } = await site(t)
  const r = await runModule(a11y, { target_url: `${origin}/`, params: { max_urls: 20 } })
  assert.deepEqual(
    r.checks.map((c) => c.url.slice(origin.length)),
    ['/', '/about', '/blog/1a', '/blog/2a', '/blog/3a', '/menu', '/deep'],
  )
  const { unopened, ...crawl } = r.kpis.crawl
  assert.deepEqual([unopened.closed, unopened.error, unopened.links.length], [1, 1, 2])
  assert.deepEqual([crawl, r.schema_ok], [{ similar: 2, excluded: 0, truncated: false }, true])
  const one = await runModule(a11y, { target_url: `${origin}/`, params: { max_urls: 1 } })
  assert.deepEqual([one.checks.length, one.kpis], [1, undefined])
})

test('a website that shows visitors only its sign-in page says so', { skip: noBrowser, timeout: 240_000 }, async (t) => {
  const { origin } = await site(t)
  for (const [module, params] of [
    [a11y, { max_urls: 1 }],
    [lighthouse, { categories: ['seo'], max_urls: 1 }],
  ]) {
    assert.equal((await runModule(module, { target_url: `${origin}/private`, params })).kpis.login_only, true)
    assert.ok(!(await runModule(module, { target_url: `${origin}/menu`, params })).kpis?.login_only)
  }
})

test(
  'SEO & speed: measures the pages it found one after the other, the figures stay those of the start page',
  { skip: noBrowser, timeout: 240_000 },
  async (t) => {
    const { origin } = await site(t)
    const r = await runModule(lighthouse, { target_url: `${origin}/`, params: { categories: ['seo'], max_urls: 3 } })
    assert.deepEqual(
      r.kpis.pages.map((p) => [p.url.slice(origin.length), typeof p.scores.seo]),
      [
        ['/about', 'number'],
        ['/blog/1a', 'number'],
      ],
    )
    const { unopened, ...crawl } = r.kpis.crawl
    assert.ok(Array.isArray(unopened.links))
    assert.deepEqual([crawl, r.schema_ok], [{ similar: 0, excluded: 0, truncated: true }, true])
    const late = await runModule(lighthouse, {
      target_url: `${origin}/`,
      params: { categories: ['seo'], max_urls: 3, limit_s: 100, urls: [origin, `${origin}/about`] },
    })
    assert.deepEqual([late.kpis.pages.map((p) => p.scores), late.kpis.crawl.truncated], [[{}, {}], true])
  },
)

test('a stopped run keeps the pages checked so far', { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const { origin } = await site(t)
  const stopAt = async (kind, n) => {
    let stop
    const cancelled = new Promise((r) => {
      stop = r
    })
    const seen = []
    const r = await runJob(
      { uuid: 'j', run_uuid: 'j', kind, target_url: `${origin}/`, params: { max_urls: 20 }, timeout_s: 100 },
      {
        child: fileURLToPath(new URL('./child-http.mjs', import.meta.url)),
        cancelled,
        heartbeat: async () => ({ cancel: false }),
        heartbeatS: 60,
        memMb: 512,
        log: () => {},
        onSteps: async (steps) => {
          seen.push(...steps.filter((s) => s.step === 'page'))
          if (seen.length >= n) stop()
        },
      },
    )
    r.cleanup()
    return r
  }
  const { code, result } = await stopAt('a11y', 2)
  assert.deepEqual([code, result.contract.kpis.crawl.stopped, result.contract.kpis.crawl.truncated], ['cancelled', true, true])
  assert.ok(result.contract.checks.some((c) => c.state === 'ok'))
  const { code: seo, result: scores } = await stopAt('lighthouse', 2)
  assert.deepEqual([seo, scores.contract.kpis.crawl.stopped, scores.contract.kpis.pages.at(-1).scores], ['cancelled', true, {}])
  const early = await stopAt('a11y', 1) // while the search still looks for pages
  if (early.result) assert.equal(early.result.contract.kpis.crawl.stopped, true)
  const none = await stopAt('lighthouse', 1)
  assert.deepEqual([none.code, none.result], ['cancelled', null])
})
