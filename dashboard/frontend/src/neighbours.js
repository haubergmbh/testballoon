import { parseTs } from './time.js'

const at = (run) => parseTs(run.created_at).date?.getTime() || 0

// The runs right before and after the open one by time; undefined at the ends and while the open run is not in the list.
export function neighbours(runs, open) {
  const sorted = [...runs].sort((a, b) => at(a) - at(b))
  const i = sorted.findIndex((r) => r.run_uuid === open)
  return i < 0 ? {} : { before: sorted[i - 1], after: sorted[i + 1] }
}
