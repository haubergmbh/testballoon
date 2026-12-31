// Single-job mode for the runner cluster: the engine starts one fresh container per run and
// writes {job, write_token, ingest_url} as one JSON document to stdin. The runner runs the job, uploads to
// the user's ingest with the per-run write token and exits. The last stdout line is {"status": ...}.
import { ingestSink } from './sink-ingest.mjs'
import { runModule } from './jobs.mjs'

const MAX_INPUT = 2 * 1024 * 1024

// The job document from stdin, checked; throws on anything else.
export function parseOnceInput(text) {
  if (typeof text !== 'string' || text.length > MAX_INPUT) throw new Error('bad_input')
  const doc = JSON.parse(text)
  const job = doc && doc.job
  if (
    !job ||
    typeof job !== 'object' ||
    typeof job.kind !== 'string' ||
    typeof job.run_uuid !== 'string' ||
    typeof job.target_url !== 'string' ||
    typeof doc.write_token !== 'string' ||
    doc.write_token.length < 32
  ) {
    throw new Error('bad_input')
  }
  const ingest = new URL(doc.ingest_url)
  if (ingest.protocol !== 'https:' && !(process.env.RUNNER_ALLOW_HTTP_INGEST === '1' && ingest.protocol === 'http:')) {
    throw new Error('bad_input')
  }
  return { job: { uuid: job.uuid || job.run_uuid, ...job }, writeToken: doc.write_token, ingestUrl: ingest.href }
}

export async function runOnce(text, { memMb, log, cancelled = null, sinkFactory = ingestSink, run = runModule }) {
  let input
  try {
    input = parseOnceInput(text)
  } catch {
    return 'bad_input'
  }
  const { job, writeToken, ingestUrl } = input
  if (job.kind === 'loadtest') job.timeout_s = Number(job.params?.duration || 0) + 180
  const sink = sinkFactory({ url: ingestUrl })
  const load = job.kind === 'loadtest'
  const onLive = load ? (samples) => sink.live(job, writeToken, samples) : null
  const onSteps = load ? null : sink.steps?.(job, writeToken)
  // No heartbeat partner: the engine cancels by a signal to the container (main.mjs).
  const { code, result, cleanup } = await run(job, { cancelled, heartbeat: async () => ({ cancel: false }), heartbeatS: 3600, memMb, log, onLive, onSteps })
  try {
    if (!result) return code
    try {
      await sink.upload(job, writeToken, result)
    } catch (e) {
      log(`upload failed: ${e.message}`)
      return code || 'upload_failed'
    }
    return code || 'done'
  } finally {
    cleanup()
  }
}
