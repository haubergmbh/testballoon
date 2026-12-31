// CPU and memory of the runner's own container (cgroup v2) for the status page. No Docker socket.
import { readFileSync } from 'node:fs'

const EVERY_MS = 15_000

export function containerStats({ root = '/sys/fs/cgroup', version = process.env.SERVICE_VERSION || '', now = Date.now } = {}) {
  const read = (name) => {
    try {
      return readFileSync(`${root}/${name}`, 'utf8').trim()
    } catch {
      return ''
    }
  }
  const int = (text) => (/^\d+$/.test(text) ? Number(text) : undefined)
  const field = (file, key) => int((read(file).match(new RegExp(`^${key} (\\d+)$`, 'm')) || [])[1] || '')
  const start = now()
  let last = { at: start, usec: field('cpu.stat', 'usage_usec') }
  let sent = -Infinity

  // → stats at most every 15 s, else undefined (the runner asks for work every few seconds)
  return () => {
    const at = now()
    if (at - sent < EVERY_MS) return undefined
    sent = at
    const out = { uptime_s: Math.round((at - start) / 1000) }
    if (version) out.version = version
    const usec = field('cpu.stat', 'usage_usec')
    if (usec !== undefined && last.usec !== undefined && at > last.at) out.cpu_pct = (usec - last.usec) / (at - last.at) / 10
    last = { at, usec }
    const [quota, period] = read('cpu.max').split(' ').map(int)
    if (quota && period) out.cpu_limit = quota / period
    const used = int(read('memory.current'))
    if (used !== undefined) out.mem_used = Math.max(0, used - (field('memory.stat', 'inactive_file') || 0))
    const limit = int(read('memory.max'))
    if (limit !== undefined) out.mem_limit = limit
    return out
  }
}
