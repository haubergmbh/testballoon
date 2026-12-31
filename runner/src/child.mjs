// Module host, run as a child process per job: reads job.json, validates params, runs the module, which writes
// out/result.json. Has no tokens and no network path to the runner API.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MODULES } from '../modules/index.mjs'
import { stepWriter } from '../lib/steps.mjs'
import { stopOnSignal } from '../lib/stop.mjs'

const stop = stopOnSignal() // first of all: without a listener the signal ends the process
const workdir = process.argv[2]
const job = JSON.parse(readFileSync(join(workdir, 'job.json'), 'utf8'))
const mod = MODULES[job.kind]
if (!mod) {
  process.stderr.write(`unknown module ${job.kind}\n`)
  process.exit(3)
}
const problem = mod.validate(job.params || {}, job)
if (problem) {
  process.stderr.write(`invalid params: ${problem}\n`)
  process.exit(3)
}
const log = (m) => process.stderr.write(`${m}\n`)
for (const m of ['log', 'info', 'warn', 'debug', 'error']) console[m] = (...a) => log(a.join(' '))
const outDir = join(workdir, 'out')
mod
  .run({ job, workdir, outDir, log, stop, step: stepWriter(join(outDir, 'live.ndjson')) })
  .then(() => process.exit(0))
  .catch((e) => {
    log(`module error: ${e.stack || e.message}`)
    process.exit(1)
  })
