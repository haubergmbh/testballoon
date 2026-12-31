// Numbers of a load test: a histogram with 5 % wide buckets, so results of several zones can be added up exactly
// and percentiles stay within 5 %. The same rule is in db/loadlib.py.
const STEP = Math.log(1.05)

export function bucketOf(ms) {
  return ms <= 1 ? 0 : Math.ceil(Math.log(ms) / STEP)
}

export function bucketMs(bucket) {
  return Math.round(Math.exp(bucket * STEP))
}

export class Stats {
  constructor() {
    this.samples = 0
    this.errors = 0
    this.sum = 0
    this.bytes = 0
    this.min = null
    this.max = null
    this.hist = {}
    this.codes = {}
  }

  // blocked: the answer looks like a blocked address (403, 429); counted beside its class.
  add(ms, ok, bytes, code, blocked = false) {
    this.samples++
    if (!ok) this.errors++
    this.sum += ms
    this.bytes += bytes
    this.min = this.min === null ? ms : Math.min(this.min, ms)
    this.max = this.max === null ? ms : Math.max(this.max, ms)
    this.codes[code] = (this.codes[code] || 0) + 1
    if (blocked) this.codes.blocked = (this.codes.blocked || 0) + 1
    const b = bucketOf(ms)
    this.hist[b] = (this.hist[b] || 0) + 1
  }

  percentile(p) {
    let left = Math.ceil(this.samples * p)
    for (const b of Object.keys(this.hist)
      .map(Number)
      .sort((x, y) => x - y)) {
      left -= this.hist[b]
      if (left <= 0) return Math.min(bucketMs(b), Math.round(this.max))
    }
    return null
  }
}
