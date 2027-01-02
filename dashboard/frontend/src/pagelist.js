// The pages for the tests of one website as one list: entered and found ones, switched on or off.
import { folderOf } from './checks.js'

export const pathOf = (url) => {
  try {
    const u = new URL(url)
    return u.pathname + u.search
  } catch {
    return String(url)
  }
}

// [{url, path, title, on, from: 'start'|'hand'|'found', login, part}], the start page first, then by address.
// part: the folder it belongs to; /courses itself belongs to /courses when there are pages below it.
export function pageRows(data, domain) {
  if (!data || !domain) return []
  const start = `https://${domain}/`
  const titles = data.titles || {}
  const row = (p, more) => ({ url: p.url, path: pathOf(p.url), title: titles[p.url] || '', login: p.login === true, ...more })
  const of = (list, more) => (list || []).filter((p) => p.domain === domain && p.url !== start).map((p) => row(p, more(p)))
  const stored = (on) => (p) => ({ on, from: p.found ? 'found' : 'hand' })
  const rest = [...of(data.pages, stored(true)), ...of(data.off, stored(false)), ...of(data.found, () => ({ on: false, from: 'found' }))]
  rest.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))
  const rows = [row({ url: start }, { on: true, from: 'start' }), ...rest]
  const folders = new Set(rows.map((r) => folderOf(r.url)))
  for (const r of rows) {
    const own = r.path.split('?')[0].replace(/\/$/, '')
    r.part = folders.has(own) ? own : folderOf(r.url)
  }
  return rows
}

// state: '' = all, 'on' or 'off'. Every word of the query has to be in the title or the address.
export function filterPages(rows, { query = '', state = '', folder = '' } = {}) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter((r) => {
    if (state && r.on !== (state === 'on')) return false
    if (folder && r.part !== folder) return false
    const text = `${r.title} ${r.url}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

// The pages an action on several pages works on: marked and in view, never the start page.
export const markedOf = (shown, marks) => shown.filter((r) => r.from !== 'start' && marks.has(r.url))

// What a switch changed, before the server has answered.
export function switched(data, urls, on) {
  const set = new Set(urls)
  const moved = []
  const keep = (list, found) =>
    (list || []).filter((p) => {
      if (!set.has(p.url)) return true
      moved.push(found ? { ...p, found: true } : p)
      return false
    })
  const pages = on ? data.pages || [] : keep(data.pages)
  const off = on ? keep(data.off) : data.off || []
  const found = on ? keep(data.found, true) : data.found || []
  return { ...data, found, pages: on ? [...pages, ...moved] : pages, off: on ? off : [...off, ...moved] }
}
