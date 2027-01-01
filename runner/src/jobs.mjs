// One job, end to end: empty work dir → module in a child process (scrubbed env, own process
// group, time limit, memory limit) → heartbeat/cancel → collect checked results → upload → finish → delete.
import { spawn } from 'node:child_process'
import { closeSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanStep } from '../lib/steps.mjs'
import { STOP_SIGNAL } from '../lib/stop.mjs'

const CHILD = fileURLToPath(new URL('./child.mjs', import.meta.url))
export const LIMITS = {
  resultBytes: 15 * 1024 * 1024,
  findings: 5000,
  screenshots: 1020, // page screenshots of a crawl plus those of failed tests
  screenshotBytes: 15 * 1024 * 1024,
  traces: 3,
  traceBytes: 25 * 1024 * 1024,
  liveBytes: 4 * 1024 * 1024,
}
export const EXIT_INVALID_PARAMS = 3
const LIVE_MS = 1000
const STOP_MS = 40_000 // a stopped module has this long to write what it has
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info']

// Checks of many pages, stopped they keep the pages checked so far.
const keepsResult = (job) => ['a11y', 'lighthouse'].includes(job.kind) || (job.kind === 'qa' && job.params?.suite === 'scope')

// At most so many findings, the most severe ones first when there are more.
export function mostSevere(findings, most = LIMITS.findings) {
  if (findings.length <= most) return findings
  const rank = (f) => {
    const i = SEVERITIES.indexOf(f?.severity)
    return i < 0 ? SEVERITIES.length : i
  }
  return [...findings].sort((a, b) => rank(a) - rank(b)).slice(0, most)
}

// Load test on the dashboard's own runner: a small preview. Same limits as db/loadlib.py; checked here
// as well, so this runner never sends more, whatever the queue holds. The cluster (once.mjs) has its own limits.
export const PREVIEW = { threads: 100, duration: 600 }
export function previewAllowed(job) {
  const p = job.params || {}
  return Object.entries(PREVIEW).every(([k, max]) => Number.isInteger(p[k]) && p[k] >= 1 && p[k] <= max)
}

// Only these variables reach a module; never a token.
export function childEnv(parent, workdir, memMb) {
  const env = {
    PATH: parent.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: workdir,
    TMPDIR: join(workdir, 'tmp'),
    LANG: 'C.UTF-8',
    NODE_OPTIONS: `--max-old-space-size=${memMb}`,
  }
  if (parent.PLAYWRIGHT_BROWSERS_PATH) env.PLAYWRIGHT_BROWSERS_PATH = parent.PLAYWRIGHT_BROWSERS_PATH
  return env
}

// A file a module named in its result: must stay inside out/, be a regular file (no symlink on the way either) and fit
// the cap. outDir is a real path (runModule).
export function checkedFile(outDir, rel, maxBytes) {
  if (typeof rel !== 'string' || !rel) return null
  const full = resolve(outDir, rel)
  if (!full.startsWith(resolve(outDir) + sep)) return null
  try {
    const st = lstatSync(full)
    return st.isFile() && st.size <= maxBytes && realpathSync(full) === full ? full : null
  } catch {
    return null
  }
}

const tooLarge = (outDir, rel, maxBytes) => !checkedFile(outDir, rel, maxBytes) && Boolean(checkedFile(outDir, rel, Infinity))

export function collect(outDir) {
  const file = checkedFile(outDir, 'result.json', LIMITS.resultBytes)
  if (!file) return null
  let raw
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { _screenshots: shots, _traces: traces, ...contract } = raw
  contract.findings = Array.isArray(contract.findings) ? mostSevere(contract.findings) : []
  const screenshots = (Array.isArray(shots) ? shots : [])
    .slice(0, LIMITS.screenshots)
    .map((s) => ({
      ...s,
      path: checkedFile(outDir, s && s.file, LIMITS.screenshotBytes),
      thumbPath: checkedFile(outDir, s && s.thumb, LIMITS.screenshotBytes),
    }))
    .filter((s) => s.path)
  const named = (Array.isArray(traces) ? traces : []).slice(0, LIMITS.traces)
  const lost = named.filter((t) => tooLarge(outDir, t && t.file, LIMITS.traceBytes)).length
  if (lost) contract.traces_too_large = lost // the dashboard says why they are missing
  const traceList = named
    .map((t) => ({ label: String((t && t.label) || 'trace').slice(0, 100), path: checkedFile(outDir, t && t.file, LIMITS.traceBytes) }))
    .filter((t) => t.path)
  return { contract, screenshots, traces: traceList }
}

// pid → ppid of all processes (Linux /proc); empty elsewhere.
export function processTable(procDir = '/proc') {
  const table = new Map()
  let names = []
  try {
    names = readdirSync(procDir).filter((n) => /^\d+$/.test(n))
  } catch {
    return table
  }
  for (const n of names) {
    try {
      const stat = readFileSync(join(procDir, n, 'stat'), 'utf8')
      table.set(Number(n), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]))
    } catch {
      /* exited meanwhile */
    }
  }
  return table
}

export function descendants(table, root) {
  const out = []
  const todo = [root]
  while (todo.length) {
    const p = todo.pop()
    for (const [pid, ppid] of table)
      if (ppid === p) {
        out.push(pid)
        todo.push(pid)
      }
  }
  return out
}

function kill(pid) {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* already gone */
  }
}

// Browsers start their own process groups, so kill the whole tree, not just the module's group.
function killTree(child) {
  for (const pid of descendants(processTable(), child.pid)) kill(pid)
  kill(-child.pid)
  kill(child.pid)
}

// After the module exits, its leftovers are re-parented to init (PID 1, tini, see the Dockerfile): kill those
// seen in its tree. Zombies are reaped by init, not by us.
function killOrphans(seen) {
  const table = processTable()
  for (const pid of seen) if (table.get(pid) === 1) kill(pid)
}

// New complete lines of the file a module appends its live values to. The module is not trusted: only a regular file
// counts, each line must be a JSON object, and the total is limited.
export function liveReader(outDir, maxBytes = LIMITS.liveBytes) {
  let offset = 0
  let rest = ''
  return () => {
    const file = checkedFile(outDir, 'live.ndjson', maxBytes)
    if (!file) return []
    const buf = Buffer.alloc(256 * 1024)
    const fd = openSync(file, 'r')
    let n = 0
    try {
      n = readSync(fd, buf, 0, buf.length, offset)
    } finally {
      closeSync(fd)
    }
    offset += n
    const lines = (rest + buf.toString('utf8', 0, n)).split('\n')
    rest = lines.pop().slice(0, 4096)
    return lines.flatMap((l) => {
      try {
        const v = JSON.parse(l)
        return v && typeof v === 'object' && !Array.isArray(v) ? [v] : []
      } catch {
        return []
      }
    })
  }
}

// Sends live values while the module runs. A failed post is tried again with the next one; the run never waits for it.
export function livePump(read, send, log, maxPending = 600) {
  let pending = []
  let busy = null
  const tick = () => {
    if (busy) return busy
    pending = [...pending, ...read()].slice(-maxPending)
    if (!pending.length) return Promise.resolve()
    const batch = pending
    busy = send(batch)
      .then(() => {
        pending = pending.slice(batch.length)
      })
      .catch((e) => log(`live values not sent: ${e.message}`))
      .finally(() => {
        busy = null
      })
    return busy
  }
  return {
    tick,
    finish: async () => {
      await busy
      await tick()
    },
  }
}

// The steps of the live log, cleaned and numbered: sent twice, they count once.
export function stepReader(read, identity) {
  let n = 0
  const number = (raw) => {
    const step = cleanStep(raw, identity)
    return step ? [{ n: ++n, ...step }] : []
  }
  return { read: () => read().flatMap(number), number }
}

// Runs the module; resolves to { code: ''|error_code, result }. A cancelled run may bring a result as well.
// cancelled: a promise that stops the run too; child: another module host, for tests.
export function runModule(
  job,
  { child: childFile = CHILD, cancelled = null, heartbeat, heartbeatS, memMb, log, onLive = null, onSteps = null, env = process.env },
) {
  const workdir = mkdtempSync(join(realpathSync(tmpdir()), 'job-'))
  const outDir = join(workdir, 'out')
  mkdirSync(outDir)
  mkdirSync(join(workdir, 'tmp'))
  // The job as the module sees it: no tokens, nothing else from the runner.
  // identity = this run's login data only; the work dir is deleted after the run.
  writeFileSync(
    join(workdir, 'job.json'),
    JSON.stringify({ kind: job.kind, target_url: job.target_url, params: job.params || {}, run_uuid: job.run_uuid, identity: job.identity || null }),
    { mode: 0o600 },
  )
  return new Promise((done) => {
    let stop = ''
    const child = spawn(process.execPath, [childFile, workdir], {
      cwd: workdir,
      env: childEnv(env, workdir, memMb),
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    const seen = new Set()
    const remember = () => {
      for (const pid of descendants(processTable(), child.pid)) seen.add(pid)
    }
    let errTail = ''
    child.stderr.on('data', (d) => {
      errTail = (errTail + d.toString()).slice(-2000)
    })
    const timer = setTimeout(
      () => {
        stop = 'timeout'
        killTree(child)
      },
      Math.max(60, job.timeout_s || 900) * 1000,
    )
    let force = null
    const cancel = () => {
      if (stop) return
      stop = 'cancelled'
      remember()
      if (!keepsResult(job)) {
        killTree(child)
        return
      }
      try {
        process.kill(child.pid, STOP_SIGNAL)
      } catch {
        /* already gone */
      }
      force = setTimeout(() => killTree(child), STOP_MS)
    }
    cancelled?.then(cancel)
    const beat = setInterval(
      async () => {
        remember()
        try {
          const res = await heartbeat(job.uuid)
          if (!res || res.cancel) cancel()
        } catch (e) {
          log(`heartbeat failed: ${e.message}`)
        }
      },
      Math.max(5, heartbeatS) * 1000,
    )
    const steps = onSteps ? stepReader(liveReader(outDir), job.identity) : null
    const pump = onLive ? livePump(liveReader(outDir), onLive, log) : steps ? livePump(steps.read, onSteps, log) : null
    const live = pump ? setInterval(pump.tick, LIVE_MS) : null
    child.on('close', async (exitCode) => {
      clearTimeout(timer)
      clearTimeout(force)
      clearInterval(beat)
      clearInterval(live)
      kill(-child.pid)
      killOrphans(seen) // browsers left behind by the module
      if (pump) await pump.finish()
      let code = stop
      let result = null
      if (!code && exitCode === EXIT_INVALID_PARAMS) code = 'invalid_params'
      if (!code || (code === 'cancelled' && exitCode === 0)) {
        result = collect(outDir)
        if (!result) code ||= 'module_failed'
      }
      if (code === 'module_failed' || code === 'invalid_params') log(`module ${job.kind} failed: ${errTail.slice(-500)}`)
      if (steps && result) await onSteps(steps.number({ step: 'upload' })).catch(() => {})
      done({ code, result, cleanup: () => rmSync(workdir, { recursive: true, force: true }) })
    })
  })
}
