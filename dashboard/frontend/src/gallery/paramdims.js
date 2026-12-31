// Pure helpers for the param-dimensions settings editor. Kept out of the React
// component so the row↔dimension round-trip and the source→mode mapping are unit-tested.

// Split a comma-separated values string into trimmed, non-empty tokens.
export const csvValues = (s) =>
  String(s || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)

// Dimension objects [{param, values[], label?}] → editable rows [{param, values: 'a, b', label}].
export const dimsToRows = (dims) => (dims || []).map((d) => ({ param: d.param || '', values: (d.values || []).join(', '), label: d.label || '' }))

// Editable rows → clean dimension objects: drop rows with no param or no values; omit empty labels.
export const rowsToDims = (rows) =>
  (rows || [])
    .map((r) => ({ param: String(r.param || '').trim(), values: csvValues(r.values), label: String(r.label || '').trim() }))
    .filter((d) => d.param && d.values.length)
    .map((d) => (d.label ? d : { param: d.param, values: d.values }))

// The read endpoint's `source` → the editor's initial mode: override = custom, off = off, else (preset/unset)
// = automatic (the app-type preset applies).
export const sourceToMode = (src) => (src === 'override' ? 'custom' : src === 'off' ? 'off' : 'auto')

// The write payload's `dimensions` for a given mode: null = automatic (clear override → preset), [] = off,
// [...] = the custom override parsed from rows.
export const dimensionsForMode = (mode, rows) => (mode === 'auto' ? null : mode === 'off' ? [] : rowsToDims(rows))
