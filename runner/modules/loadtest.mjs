// Load test of one zone: `threads` users repeat a path or a recorded flow against the target until
// `duration` is over. Only the target host is ever contacted. Live values go to out/live.ndjson, one line per
// interval; the runner sends them on (the module has no token).
import { appendFileSync } from 'node:fs'
import https from 'node:https'
import { join } from 'node:path'
import { Stats } from '../lib/load-stats.mjs'
import { httpsUrl, writeResult } from './util.mjs'

export const INTERVAL_MS = 2000
const REQUEST_TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 5
const MAX_STEPS = 2000
const MIN_PAUSE_AFTER_ERROR_MS = 250 // a refused connection must not turn into a busy loop
const ROUND_PAUSE_MS = 1000 // a user pauses after each round, so the load follows the users and not the distance to the target
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']

const intIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max

export function validate(params, job) {
  if (!httpsUrl(job.target_url)) return 'target must be https'
  if (!intIn(params.threads, 1, 500)) return 'threads'
  if (!intIn(params.rampup, 0, 3600)) return 'rampup'
  if (!intIn(params.duration, 1, 3600)) return 'duration'
  if (typeof params.zone !== 'string' || !/^[a-z0-9]{2,16}$/.test(params.zone)) return 'zone'
  if (params.path !== undefined && (typeof params.path !== 'string' || !params.path.startsWith('/'))) return 'path'
  if (params.steps !== undefined) {
    if (!Array.isArray(params.steps) || !params.steps.length || params.steps.length > MAX_STEPS) return 'steps'
    if (!params.steps.every((s) => s && METHODS.includes(s.m) && typeof s.p === 'string' && s.p.startsWith('/'))) return 'steps'
  }
  return ''
}

const sleep = (ms) =>
  new Promise((r) => {
    setTimeout(r, ms)
  })

// Cookies of one user, kept for one round of the flow. Domain and path rules do not matter on a single host.
export class Cookies {
  constructor() {
    this.jar = new Map()
  }

  store(setCookie) {
    for (const line of setCookie || []) {
      const [pair] = line.split(';')
      const eq = pair.indexOf('=')
      if (eq > 0) this.jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
    }
  }

  header() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ')
  }
}

// One request; resolves to { status, bytes, location, setCookie } and rejects on transport errors.
function request(origin, agent, step, cookies, onConnect, requestImpl) {
  return new Promise((resolve, reject) => {
    const headers = { 'user-agent': 'TestBalloon-Load/1', accept: '*/*', ...(step.h || {}) }
    const cookie = cookies.header()
    if (cookie) headers.cookie = cookie
    if (step.b) headers['content-length'] = Buffer.byteLength(step.b)
    const req = requestImpl(
      { protocol: origin.protocol, hostname: origin.hostname, port: origin.port || undefined, path: step.p, method: step.m, agent, headers },
      (res) => {
        let bytes = 0
        res.on('data', (d) => {
          bytes += d.length
        })
        res.on('end', () => resolve({ status: res.statusCode, bytes, location: res.headers.location, setCookie: res.headers['set-cookie'] }))
        res.on('error', reject)
      },
    )
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error('timeout')))
    req.on('socket', (s) => {
      if (!s.connecting) return
      let from = Date.now()
      s.once('lookup', () => {
        from = Date.now()
      })
      s.once('connect', () => onConnect(Date.now() - from))
    })
    req.on('error', reject)
    req.end(step.b || undefined)
  })
}

// Follows redirects on the target host only; elsewhere the redirect itself is the answer.
async function sample(origin, agent, step, cookies, onConnect, requestImpl) {
  const from = performance.now()
  let current = step
  let bytes = 0
  try {
    for (let hop = 0; ; hop++) {
      const res = await request(origin, agent, current, cookies, onConnect, requestImpl)
      bytes += res.bytes
      cookies.store(res.setCookie)
      if (res.status >= 300 && res.status < 400 && res.location && hop < MAX_REDIRECTS) {
        const next = URL.canParse(res.location, new URL(current.p, origin)) ? new URL(res.location, new URL(current.p, origin)) : null
        if (next && next.origin === origin.origin) {
          const keep = res.status === 307 || res.status === 308
          current = keep ? { ...current, p: next.pathname + next.search } : { m: 'GET', p: next.pathname + next.search }
          continue
        }
      }
      return {
        ms: performance.now() - from,
        ok: res.status < 400,
        bytes,
        code: `${Math.floor(res.status / 100)}xx`,
        blocked: res.status === 403 || res.status === 429,
        transport: false,
      }
    }
  } catch {
    return { ms: performance.now() - from, ok: false, bytes, code: 'none', transport: true }
  }
}

// Runs the load; emit(sample) is called once per interval. Returns the totals of this zone.
export async function drive({ origin, params, emit, requestImpl = https.request, intervalMs = INTERVAL_MS, pauseMs = ROUND_PAUSE_MS }) {
  const steps = params.steps || [{ m: 'GET', p: params.path || '/' }]
  const total = new Stats()
  let slice = new Stats()
  let connectMs = null
  let users = 0
  let stopped = false
  const agents = []
  const onConnect = (ms) => {
    connectMs = connectMs === null ? ms : Math.min(connectMs, ms)
  }
  const begin = Date.now()
  const end = begin + params.duration * 1000

  async function user(i) {
    await sleep((params.rampup * 1000 * i) / params.threads)
    if (stopped) return
    users++
    const agent = new https.Agent({ keepAlive: true, maxSockets: 1 })
    agents.push(agent)
    while (!stopped) {
      const cookies = new Cookies()
      for (const step of steps) {
        if (step.w) await sleep(step.w)
        if (stopped) return
        const r = await sample(origin, agent, step, cookies, onConnect, requestImpl)
        if (stopped) return // cut off by the end of the test, not an answer of the target
        total.add(r.ms, r.ok, r.bytes, r.code, r.blocked)
        slice.add(r.ms, r.ok, r.bytes, r.code, r.blocked)
        if (r.transport) await sleep(MIN_PAUSE_AFTER_ERROR_MS)
      }
      await sleep(pauseMs)
    }
  }

  let last = begin
  let sent = -1
  // The dashboard keeps one sample per second t: at the end only the final one is sent, so that all add up to the total.
  const flush = (final) => {
    const now = Date.now()
    const t = Math.round((now - begin) / 1000)
    if (!final && (t <= sent || t >= params.duration)) return
    sent = t
    const s = slice
    slice = new Stats()
    emit({
      t,
      at: Math.floor(now / 1000),
      span_ms: now - last,
      users,
      requests: s.samples,
      errors: s.errors,
      avg_ms: s.samples ? Math.round(s.sum / s.samples) : null,
      p95_ms: s.percentile(0.95),
      bytes: s.bytes,
      codes: s.codes,
      connect_ms: connectMs,
    })
    last = now
  }
  const timer = setInterval(() => flush(false), intervalMs)
  const running = Array.from({ length: params.threads }, (_, i) => user(i))
  await sleep(end - Date.now())
  stopped = true
  clearInterval(timer)
  flush(true)
  for (const a of agents) a.destroy()
  await Promise.race([Promise.allSettled(running), sleep(1000)])
  return {
    zone: params.zone,
    threads: params.threads,
    samples: total.samples,
    errors: total.errors,
    sum_ms: Math.round(total.sum),
    min_ms: total.min === null ? null : Math.round(total.min),
    max_ms: total.max === null ? null : Math.round(total.max),
    bytes: total.bytes,
    codes: total.codes,
    seconds: (Date.now() - begin) / 1000,
    connect_ms: connectMs,
    hist: total.hist,
  }
}

async function run({ job, outDir }) {
  const live = join(outDir, 'live.ndjson')
  const wait = Number(job.params.start_at) * 1000 - Date.now() // all zones start at the same moment
  if (wait > 0) await sleep(Math.min(wait, 60_000))
  const start = Date.now()
  const part = await drive({ origin: new URL(new URL(job.target_url).origin), params: job.params, emit: (s) => appendFileSync(live, `${JSON.stringify(s)}\n`) })
  // Whether the whole run passed is decided where all zones come together (the ingest).
  writeResult(outDir, {
    suite: 'load',
    stage: 'load',
    passed: 0,
    failed: 0,
    skipped: 0,
    duration_ms: Date.now() - start,
    artifact_keys: [],
    findings: [],
    tool_versions: { 'testballoon-load': '1' },
    load_part: part,
  })
}

export default { validate, run }
