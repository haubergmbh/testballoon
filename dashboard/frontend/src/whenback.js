// Loading while the place that keeps the settings is away for a moment (api.control): ask again until it answers.
// No React, unit-tested in test/whenback.test.mjs.
export const AWAY = 'account_unavailable'

// Seconds until the next try, about 15 minutes in total.
const WAITS = [3, 5, 10, 15, ...Array(28).fill(30)]

export const isAway = (error) => error?.message === AWAY

// read() -> Promise. onData(answer) for every answer, one with `offline` holds only what the dashboard keeps itself;
// onWait() before each further try; onFail(error) at any other error or when the tries are used up. Returns stop().
export function loadWhenBack(read, { onData, onWait, onFail }, later = setTimeout) {
  let stopped = false
  const attempt = (n) => {
    const again = () => {
      if (n >= WAITS.length) return false
      onWait()
      later(() => {
        if (!stopped) attempt(n + 1)
      }, WAITS[n] * 1000)
      return true
    }
    read().then(
      (r) => {
        if (stopped) return
        onData(r)
        if (r?.offline) again()
      },
      (e) => {
        if (!stopped && !(isAway(e) && again())) onFail(e)
      },
    )
  }
  attempt(0)
  return () => {
    stopped = true
  }
}
