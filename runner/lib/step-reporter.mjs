// Playwright reporter: writes the start of every test, and its failure, to the live log (steps.mjs).
import { stepWriter } from './steps.mjs'

export default class StepReporter {
  constructor({ file }) {
    this.step = stepWriter(file)
    this.count = 0
    this.total = 0
  }

  onBegin(_config, suite) {
    this.total = suite.allTests().length
  }

  onTestBegin(test, result) {
    if (result.retry === 0) this.count++
    this.step(...this.about(test, { i: this.count, of: this.total }))
  }

  onTestEnd(test, result) {
    if (result.status === test.expectedStatus || result.status === 'skipped') return
    const [, about] = this.about(test)
    this.step(result.retry < test.retries ? 'retry' : 'failed', about)
  }

  // The project is named after the device, or device·role (qa.mjs). Our own page tests carry the address in the title.
  about(test, more = {}) {
    const [device, role] = String(test.parent.project()?.name || '').split('·')
    const [, page] = /^reachable: (.+)$/.exec(test.title) || []
    return [page ? 'page' : 'test', { ...(page ? { page } : { title: test.title }), device, role, ...more }]
  }

  printsToStdio() {
    return false
  }
}
