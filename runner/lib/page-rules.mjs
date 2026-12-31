// What the user leaves out of a search for pages: paths such as /old/*, where * stands for any text. No regular expressions.
const MAX_PATTERNS = 50
const MAX_LENGTH = 200

export function excludeProblem(list) {
  const ok =
    list === undefined ||
    (Array.isArray(list) && list.length <= MAX_PATTERNS && list.every((p) => typeof p === 'string' && p.startsWith('/') && p.length <= MAX_LENGTH))
  return ok ? '' : `exclude must be up to ${MAX_PATTERNS} paths`
}

export const depthProblem = (n) => (n === undefined || (Number.isInteger(n) && n >= 1 && n <= 10) ? '' : 'max_depth must be 1..10')

function decoded(text) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

// The parts between the stars in their order; upper and lower case count as the same.
function matches(pattern, text) {
  const parts = pattern.split('*')
  if (parts.length === 1) return pattern === text
  const last = parts.pop()
  if (!text.startsWith(parts[0])) return false
  let at = parts[0].length
  for (const part of parts.slice(1)) {
    const hit = text.indexOf(part, at)
    if (hit < 0) return false
    at = hit + part.length
  }
  return text.length - last.length >= at && text.endsWith(last)
}

// (url) => whether a pattern leaves it out. /old/* also means /old itself. A pattern with ? is compared with the query as well.
export function excluder(list) {
  const rules = (list || []).map((p) => decoded(p).toLowerCase())
  return (url) => {
    const u = new URL(url)
    const path = decoded(u.pathname).toLowerCase()
    const full = path + decoded(u.search).toLowerCase()
    return rules.some((p) => {
      if (p.includes('?')) return matches(p, full)
      return matches(p, path) || matches(p, path.endsWith('/') ? path.slice(0, -1) : path + '/')
    })
  }
}
