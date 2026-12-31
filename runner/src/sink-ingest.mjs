// Result sink: the dashboard's ingest, authenticated with the per-run write token. The ingest
// accepts the token only while the job runs and only for its run_uuid. The cluster uses the same sink.
import { readFileSync } from 'node:fs'

// What a page screenshot brings along for the comparison with the previous run.
const PAGE_FIELDS = ['group_key', 'width', 'height', 'sha256', 'phash', 'meta']

export function ingestSink({ url, fetchImpl = fetch }) {
  const base = url.replace(/\/+$/, '')
  async function post(path, token, body, timeoutMs = 60_000) {
    const res = await fetchImpl(`${base}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.status !== 201) throw Object.assign(new Error(`ingest ${path} failed (${res.status})`), { status: res.status })
  }
  return {
    // Live values of a load test while it runs (one zone).
    live(job, token, samples) {
      return post('/live', token, { run_uuid: job.run_uuid, zone: job.params.zone, samples })
    },
    // Live log of one run: send(steps). An ingest that does not take it (older version) is not asked again.
    steps(job, token) {
      let refused = false
      return async (steps) => {
        if (refused) return
        try {
          await post('/live', token, { run_uuid: job.run_uuid, steps }, 5_000)
        } catch (e) {
          refused = e.status >= 400 && e.status < 500
          throw e
        }
      }
    },
    // result: { contract, screenshots: [{path, page_url, kind, name}], traces: [{path, label}] }
    async upload(job, token, result) {
      const runUuid = job.run_uuid
      for (const s of result.screenshots) {
        await post('/screenshot', token, {
          run_uuid: runUuid,
          image_b64: readFileSync(s.path).toString('base64'),
          page_url: s.page_url || '',
          kind: s.kind || 'page',
          name: s.name || '',
          ...(s.thumbPath ? { thumb_b64: readFileSync(s.thumbPath).toString('base64') } : {}),
          ...Object.fromEntries(PAGE_FIELDS.filter((k) => s[k] !== undefined).map((k) => [k, s[k]])),
        })
      }
      for (const t of result.traces) {
        await post('/trace', token, { run_uuid: runUuid, label: t.label, zip_b64: readFileSync(t.path).toString('base64') })
      }
      // The run row last: once it exists the dashboard shows the run with its artifacts.
      await post('/ingest', token, { ...result.contract, run_uuid: runUuid, target: job.target_url, origin: 'manual' })
    },
  }
}
