// What the signed-in account may do, from /api/config: { admin, areas: { smoke: 'read' | 'execute' } }.
// null = not loaded yet, hides nothing. The server checks every request, this only keeps useless buttons away.
import { areaOf } from './areas.js'

export const isAdmin = (access) => !access || access.admin === true

// name: an area, a view below it or the suite of a run.
export function canIn(access, name, level = 'read') {
  if (isAdmin(access)) return true
  const own = (access.areas || {})[areaOf(name)]
  return own === 'execute' || (level === 'read' && own === 'read')
}

// The whole suite starts these at once.
export const canStartSuite = (access) => ['smoke', 'security', 'accessibility', 'lighthouse'].every((a) => canIn(access, a, 'execute'))

const FOR_ALL = new Set(['account', 'status'])

// Navigation without the pages the account may not open: settings are for admins, and so are pages of plugins that name no right.
export function gateAccess({ sections, accountItems }, access) {
  if (isAdmin(access)) return { sections, accountItems }
  const own = (c, section) => !c.key.startsWith('settings-') && (!c.key.startsWith('plugin:') || Boolean(c.need && canIn(access, section, c.need)))
  return {
    sections: sections
      .filter((s) => s.key === '' || canIn(access, s.key))
      .map((s) => {
        const children = (s.children || []).filter((c) => own(c, s.key))
        return { ...s, children: children.length ? children : undefined }
      }),
    accountItems: accountItems.filter((i) => FOR_ALL.has(i.key)),
  }
}
