// TestBalloon runner: claims jobs, runs each in a child process, uploads results with the per-run
// write token. No database, no keys, no Docker socket. RUNNER_TOKEN arrives on stdin (entrypoint.sh).
import { readFileSync } from 'node:fs'
import { dashboardSource } from './source-dashboard.mjs'
import { ingestSink } from './sink-ingest.mjs'
import { previewAllowed, runModule } from './jobs.mjs'
import { targetBlocked } from './netfilter.mjs'
import { startPlugins } from './plugins.mjs'
import { containerStats } from '../lib/container-stats.mjs'

const log = (m) => process.stderr.write(`${new Date().toISOString()} ${m}\n`)
const intEnv = (name, def, min, max) => {
  const n = Number.parseInt(process.env[name] || '', 10)
  return Math.max(min, Math.min(Number.isFinite(n) ? n : def, max))
}

if (process.env.RUNNER_MODE === 'once') {
  const { runOnce } = await import('./once.mjs')
  const cancelled = new Promise((resolve) => {
    process.once('SIGTERM', resolve)
  }) // how the engine ends a run
  const status = await runOnce(readFileSync(0, 'utf8'), { memMb: intEnv('RUNNER_MODULE_MEM_MB', 1024, 256, 8192), log, cancelled })
  process.stdout.write(`${JSON.stringify({ status })}\n`)
  process.exit(status === 'done' ? 0 : 2)
}

const token = readFileSync(0, 'utf8').trim()
if (token.length < 32) {
  log('RUNNER_TOKEN missing or too short')
  process.exit(1)
}
const source = dashboardSource({
  url: process.env.DASHBOARD_RUNNER_URL || 'http://dashboard:8091',
  token,
  kind: process.env.RUNNER_KIND || undefined,
  stats: containerStats(),
})
const sink = ingestSink({ url: process.env.INGEST_URL || 'http://ingest:8080' })
// The dashboard enforces the real limit. 0 = plugins only, no jobs.
const SLOTS = intEnv('RUNNER_SLOTS', 1, 0, 4)
const MEM_MB = intEnv('RUNNER_MODULE_MEM_MB', 1024, 256, 8192)
const IDLE_MS = intEnv('RUNNER_POLL_S', 5, 1, 60) * 1000
let stopping = false

async function runOne(claimed) {
  const { job, writeToken, heartbeatS } = claimed
  log(`job ${job.uuid} ${job.kind} started`)
  const load = job.kind === 'loadtest'
  if (load && !previewAllowed(job)) {
    log(`job ${job.uuid} refused: load test above the limits of this runner`)
    await source.finish(job.uuid, false, 'invalid_params').catch((e) => log(`finish failed: ${e.message}`))
    return
  }
  if (await targetBlocked(job.target_url)) {
    log(`job ${job.uuid} refused: the site is in a private network, see TEST_NETWORKS`)
    await source.finish(job.uuid, false, 'private_network').catch((e) => log(`finish failed: ${e.message}`))
    return
  }
  const { code, result, cleanup } = await runModule(job, {
    heartbeat: (u) => source.heartbeat(u),
    heartbeatS,
    memMb: MEM_MB,
    log,
    onLive: load ? (samples) => sink.live(job, writeToken, samples) : null,
    onSteps: load ? null : sink.steps(job, writeToken),
  })
  let finalCode = code
  try {
    if (result) {
      // a stopped run may have one too
      try {
        await sink.upload(job, writeToken, result)
      } catch (e) {
        log(`job ${job.uuid} upload failed: ${e.message}`)
        finalCode ||= 'upload_failed'
      }
    }
  } finally {
    cleanup()
  }
  await source.finish(job.uuid, !finalCode, finalCode).catch((e) => log(`finish failed: ${e.message}`))
  log(`job ${job.uuid} ${finalCode || 'done'}`)
}

async function slot(n) {
  while (!stopping) {
    let claimed = null
    try {
      claimed = await source.claim()
    } catch (e) {
      log(`slot ${n}: ${e.message}`)
    }
    if (claimed) await runOne(claimed)
    else await new Promise((r) => setTimeout(r, IDLE_MS))
  }
}

for (const sig of ['SIGTERM', 'SIGINT'])
  process.on(sig, () => {
    stopping = true
    process.exit(0)
  })
const plugins = await startPlugins({ log, token }).catch((e) => {
  log(`plugin error: ${e.message}`)
  process.exit(1)
})
log(`runner up, ${SLOTS} slot(s)${plugins.length ? ', plugins: ' + plugins.join(', ') : ''}`)
await Promise.all(Array.from({ length: SLOTS }, (_, i) => slot(i + 1)))
