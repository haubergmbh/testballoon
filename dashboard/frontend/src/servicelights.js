// The services of the status page (api/status) in one word for the overview: the worst state wins. Pure.
export function systemState(services) {
  const list = services || []
  const has = (state) => list.some((s) => s.state === state)
  const state = has('down') ? 'down' : has('warn') ? 'warn' : list.length && list.every((s) => s.state === 'ok') ? 'ok' : 'unknown'
  return { state, running: list.filter((s) => s.state === 'ok').length, total: list.length }
}
