// Tiny client-side CSV export. Columns: [{label, value(row)}].
export function toCsv(rows, columns) {
  const esc = (v) => {
    let s = v == null ? '' : String(v)
    if (typeof v === 'string' && /^[=+\-@\t\r]./s.test(s)) s = "'" + s // a spreadsheet would run it as a formula
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
  }
  const header = columns.map((c) => esc(c.label)).join(',')
  const body = rows.map((r) => columns.map((c) => esc(c.value(r))).join(',')).join('\n')
  return header + '\n' + body
}

// Per-run detail export: the run's findings as CSV rows. Falls back to a single
// summary row when a run carries no findings (e.g. QA/performance), so the download is never empty.
export function runFindingsCsv(run, findings) {
  const cols = [
    { label: 'severity', value: (f) => f.severity },
    { label: 'tool', value: (f) => f.tool },
    { label: 'title', value: (f) => f.name },
    { label: 'url', value: (f) => f.url },
    { label: 'reference', value: (f) => f.reference },
    { label: 'detail', value: (f) => f.detail },
  ]
  if (findings && findings.length) return toCsv(findings, cols)
  const summary = [
    { label: 'suite', value: (r) => r.suite },
    { label: 'target', value: (r) => r.target },
    { label: 'status', value: (r) => r.status },
    { label: 'passed', value: (r) => r.passed },
    { label: 'failed', value: (r) => r.failed },
    { label: 'skipped', value: (r) => r.skipped },
    { label: 'duration_ms', value: (r) => r.duration_ms },
    { label: 'kpis', value: (r) => (r.kpis ? JSON.stringify(r.kpis) : '') },
  ]
  return toCsv([run], summary)
}

export function downloadCsv(filename, csv) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
