// Runner plugins: Enterprise services that run inside the runner next to the job queue, e.g. the
// recorder. Each plugin is a folder <dir>/<name>/service.mjs exporting start({ log, env, token }). The OS image has
// none. A plugin that fails to load or start stops the runner (no silent fallback), like the dashboard plugins.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/

export async function startPlugins({ dir = process.env.RUNNER_PLUGINS_DIR || '/runner/plugins', log, token, env = process.env } = {}) {
  if (!existsSync(dir)) return []
  const started = []
  for (const name of readdirSync(dir).sort()) {
    const service = join(dir, name, 'service.mjs')
    if (name.startsWith('.') || !statSync(join(dir, name)).isDirectory() || !existsSync(service)) continue
    if (!NAME_RE.test(name)) throw new Error(`plugin ${JSON.stringify(name)}: bad name`)
    const mod = await import(pathToFileURL(service).href)
    if (typeof mod.start !== 'function') throw new Error(`plugin ${name}: start() missing`)
    await mod.start({ log: (m) => log(`${name}: ${m}`), env, token })
    started.push(name)
  }
  return started
}
