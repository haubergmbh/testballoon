// A stopped run keeps what it has checked so far: the runner sends SIGUSR2 and the module writes its result at once.
// Not SIGTERM, on which Playwright closes its browsers itself.
export const STOP_SIGNAL = 'SIGUSR2'
export const NO_STOP = { stopped: false, now: new Promise(() => {}) }

// { stopped, now }: now resolves with the signal, so work in progress can be left behind.
export function stopOnSignal(proc = process) {
  const stop = { stopped: false }
  stop.now = new Promise((resolve) => {
    proc.once(STOP_SIGNAL, () => {
      stop.stopped = true
      resolve()
    })
  })
  return stop
}
