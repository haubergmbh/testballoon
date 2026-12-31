// Query-parameter dimensions for the screenshot gallery. The same page captured in N
// language/param variants (e.g. ?lang=de, ?lang=en, no-lang) should share ONE tile + a switcher instead of
// showing N times. `dims` = [{param, values[], label?}] (effective, from the backend). ONLY the listed values
// count as a dimension — e.g. ?lang=fr (not listed) stays a separate page. Pure logic, unit-tested; the
// React Gallery imports these and renders the switcher.

// Browser/device of a screenshot: capture.mjs device-prefixes the group_key for non-desktop presets
// (`<preset>|<url>`) and tags meta.device; unprefixed = desktop. Lets the gallery group/filter by preset.
export function shotDevice(s) {
  if (s && s.meta && s.meta.device) return String(s.meta.device)
  const m = /^([a-z0-9]+)\|/.exec(s && s.group_key ? s.group_key : '')
  return m ? m[1] : 'desktop'
}

// The page URL with the configured dimension params REMOVED (only when their value is a listed one), so all
// variants of a page collapse to the same base. Unparseable/absent → the raw url.
export function baseUrlOf(url, dims) {
  if (!url || !dims || !dims.length) return url || ''
  try {
    const u = new URL(url)
    for (const d of dims) {
      const v = u.searchParams.get(d.param)
      if (v !== null && (d.values || []).includes(v)) u.searchParams.delete(d.param)
    }
    u.search = u.searchParams.toString()
    return u.toString()
  } catch {
    return url
  }
}

// The variant label of a shot = the listed dimension values present (e.g. 'de'); '' = the base/Standard variant.
export function variantValueOf(url, dims) {
  if (!url || !dims || !dims.length) return ''
  try {
    const u = new URL(url)
    const parts = []
    for (const d of dims) {
      const v = u.searchParams.get(d.param)
      if (v !== null && (d.values || []).includes(v)) parts.push(v)
    }
    return parts.join(' · ')
  } catch {
    return ''
  }
}

// Collapse a run's shots into gallery tiles. With no dims → one tile per shot (variants: []). Otherwise shots
// are grouped by device + base URL; a single-member group is a plain tile, a multi-member group becomes one
// tile for the chosen variant (variantSel[groupKey], default the first = Standard-first-sorted) plus a sorted
// `variants` list ('' Standard first, then alphabetical) that drives the switcher chips.
export function collapseShots(shots, dims, variantSel = {}) {
  const list = Array.isArray(shots) ? shots : []
  if (!dims || !dims.length) return list.map((s) => ({ shot: s, variants: [] }))
  const groups = new Map()
  for (const s of list) {
    const key = shotDevice(s) + '|' + baseUrlOf(s.page_url, dims)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(s)
  }
  const out = []
  for (const [key, members] of groups) {
    if (members.length === 1) {
      out.push({ shot: members[0], variants: [] })
      continue
    }
    const variants = members
      .map((s) => ({ value: variantValueOf(s.page_url, dims), shot: s }))
      .sort((a, b) => (a.value === '' ? -1 : b.value === '' ? 1 : a.value.localeCompare(b.value)))
    const chosen = variantSel[key]
    const sel = variants.find((v) => v.value === chosen) || variants[0]
    out.push({ shot: sel.shot, variants, groupKey: key })
  }
  return out
}
