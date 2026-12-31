// Job source: the dashboard's internal runner API. Another source needs
// the same three calls; the runner core does not know where jobs come from.
// stats() → values of the own container for the status page, or undefined when it is not time yet.
// kind: the one kind of run a runner of its own takes (plugin contract v17); the usual runner names none.
export function dashboardSource({ url, token, kind, fetchImpl = fetch, stats = () => undefined }) {
  const base = url.replace(/\/+$/, '')
  async function call(path, body) {
    const res = await fetchImpl(`${base}/internal/runner/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    const data = await res.json().catch(() => ({}))
    return { status: res.status, data }
  }
  return {
    // → { job, writeToken, heartbeatS } or null
    async claim() {
      const { status, data } = await call('claim', { kind, stats: stats() })
      if (status !== 200) throw new Error(`claim failed (${status})`)
      if (!data.job) return null
      return { job: data.job, writeToken: data.write_token, heartbeatS: data.heartbeat_s || 20 }
    },
    // → { cancel } or null when the job is no longer running
    async heartbeat(jobUuid) {
      const { status, data } = await call('heartbeat', { uuid: jobUuid, kind, stats: stats() })
      if (status === 409) return null
      if (status !== 200) throw new Error(`heartbeat failed (${status})`)
      return { cancel: Boolean(data.cancel) }
    },
    async finish(jobUuid, ok, errorCode = '') {
      const { status } = await call('finish', { uuid: jobUuid, ok, kind, error_code: errorCode })
      return status === 200
    },
  }
}
