// Turn an uploaded file into { name, spec } for the test library import. A .json file is a
// TestBalloon bundle ({ name, spec }); any other accepted file is Playwright code taken as-is. The server
// validates the spec (F2) either way; this only shapes the request.
export const SPEC_MAX_BYTES = 102400
export const CODE_EXT = /\.(spec|test)?\.?(ts|js|mjs)$/i

export function parseSpecFile(fileName, text) {
  const file = String(fileName || '')
  if (new TextEncoder().encode(text).length > SPEC_MAX_BYTES) return { error: 'too_large' }
  if (/\.json$/i.test(file)) {
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      return { error: 'bad_json' }
    }
    const spec = parsed && typeof parsed.spec === 'string' ? parsed.spec : ''
    if (!spec) return { error: 'no_spec' }
    const name = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : file.replace(/\.json$/i, '')
    return { name, spec }
  }
  if (!CODE_EXT.test(file)) return { error: 'bad_type' }
  if (!String(text).trim()) return { error: 'no_spec' }
  return { name: file.replace(/\.(spec|test)\.(ts|js|mjs)$/i, '').replace(/\.(ts|js|mjs)$/i, ''), spec: String(text) }
}
