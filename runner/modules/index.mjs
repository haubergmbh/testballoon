// Module registry. Contract per module:
//   validate(params, job) -> '' when fine, else a short reason (the job fails with invalid_params)
//   run({ job, workdir, outDir, log })   writes outDir/result.json (result contract + optional
//                                         _screenshots [{file, page_url, kind}] / _traces [{file, label}])
// A module must stay a browser/Node module without its own system packages. A tool that needs more
// (ZAP) ships as its own runner image with its own registry entry.
import a11y from './a11y.mjs'
import basecheck from './basecheck.mjs'
import lighthouse from './lighthouse.mjs'
import loadtest from './loadtest.mjs'
import qa from './qa.mjs'

export const MODULES = { qa, a11y, lighthouse, basecheck, loadtest }
