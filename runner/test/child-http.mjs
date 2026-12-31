// The module host for tests against a local site: the modules themselves only take https addresses.
import { MODULES } from '../modules/index.mjs'

for (const module of Object.values(MODULES)) module.validate = () => ''
await import('../src/child.mjs')
